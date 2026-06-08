chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'ping') {
    sendResponse({ success: true });
    return false;
  }
  
  if (request.action === 'extractCommentsFromPage') {
    extractCommentsWithReplies(request.articleId).then((result) => {
      sendResponse(result);
    });
    return true;
  }
  
  if (request.action === 'checkNextPage') {
    const hasNext = checkNextPageExists();
    sendResponse({ hasNext });
    return false;
  }
  
  if (request.action === 'getArticleTitle') {
    const title = document.title.replace('のコメント一覧 - Yahoo!ニュース', '').trim();
    sendResponse({ title });
    return false;
  }
  
  if (request.action === 'waitForArticleBody') {
    waitForArticleBody().then((found) => {
      sendResponse({ found });
    });
    return true;
  }
  
  if (request.action === 'getArticleBody') {
    const articleBody = extractArticleBody();
    sendResponse({ body: articleBody });
    return false;
  }
  
  if (request.action === 'checkNextArticlePage') {
    const result = checkNextArticlePageExists();
    sendResponse(result);
    return false;
  }
  
  if (request.action === 'getArticleUrlFromPickup') {
    const articleUrl = extractArticleUrlFromPickup();
    sendResponse({ articleUrl });
    return false;
  }
});

function checkNextPageExists() {
  const links = document.querySelectorAll('a[href*="page="]');
  for (const link of links) {
    const href = link.getAttribute('href');
    const match = href.match(/page=(\d+)/);
    if (match) {
      const pageNum = parseInt(match[1]);
      const currentUrl = window.location.href;
      const currentMatch = currentUrl.match(/page=(\d+)/);
      const currentPage = currentMatch ? parseInt(currentMatch[1]) : 1;
      if (pageNum === currentPage + 1) {
        return true;
      }
    }
  }
  
  const nextLinks = document.querySelectorAll('a, button');
  for (const el of nextLinks) {
    const text = el.textContent.trim();
    if (text === '次へ') {
      return true;
    }
  }
  
  return false;
}

async function extractCommentsWithReplies(articleId) {
  const replyButtons = document.querySelectorAll('button, [role="button"], a');
  const buttonsToClick = [];
  
  for (const btn of replyButtons) {
    const text = btn.textContent.trim();
    if (text.includes('返信') && (text.includes('件') || text.includes('表示') || text === '返信')) {
      const match = text.match(/(\d+)件/);
      if (match && parseInt(match[1]) === 0) continue;
      buttonsToClick.push(btn);
    }
  }
  
  for (const btn of buttonsToClick) {
    try {
      btn.click();
      await new Promise(resolve => setTimeout(resolve, 300));
    } catch (e) {}
  }
  
  if (buttonsToClick.length > 0) {
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  
  return extractCommentsData(articleId);
}

function extractCommentsData(articleId) {
  const comments = [];
  
  const jsonScripts = document.querySelectorAll('script[type="application/json"]');
  for (const script of jsonScripts) {
    try {
      const data = JSON.parse(script.textContent);
      const found = findCommentsInJsonData(data);
      if (found.length > 0) {
        return buildResult(articleId, found);
      }
    } catch (e) {}
  }
  
  const commentLis = document.querySelectorAll('li.sc-169yn8p-0, li[class*="iERLZJ"]');
  
  commentLis.forEach((li) => {
    const allCmtElements = li.querySelectorAll('[data-cl-params*="cmt_id"]');
    if (allCmtElements.length === 0) return;
    
    const processedIds = new Set();
    let parentComment = null;
    
    allCmtElements.forEach((el) => {
      const params = el.getAttribute('data-cl-params') || '';
      const cmtIdMatch = params.match(/cmt_id:([^;]+)/);
      if (!cmtIdMatch) return;
      
      const cmtId = cmtIdMatch[1];
      if (processedIds.has(cmtId)) return;
      processedIds.add(cmtId);
      
      const container = findCommentContainer(el);
      if (!container) return;
      
      const comment = extractCommentFromDOM(container);
      if (!comment || !comment.text) return;
      
      comment.id = cmtId;
      comment.replies = [];
      
      const isInReplyArea = el.closest('[class*="sc-1uamfby"], [class*="HtRNg"]') !== null;
      
      if (!isInReplyArea && !parentComment) {
        parentComment = comment;
        comments.push(comment);
      } else if (parentComment) {
        parentComment.replies.push(comment);
      } else {
        comments.push(comment);
      }
    });
  });
  
  if (comments.length === 0) {
    const fallbackComments = extractCommentsFallback();
    if (fallbackComments.length > 0) {
      return buildResult(articleId, fallbackComments);
    }
  }
  
  return buildResult(articleId, comments);
}

function buildResult(articleId, comments) {
  return {
    articleId,
    articleUrl: window.location.href.replace('/comments', '').replace(/\?.*$/, ''),
    articleTitle: document.title.replace('のコメント一覧 - Yahoo!ニュース', '').trim(),
    comments
  };
}

function findCommentsInJsonData(data, depth, parentKey) {
  if (depth === undefined) depth = 0;
  if (parentKey === undefined) parentKey = '';
  if (depth > 10 || !data || typeof data !== 'object') return [];
  
  const replyKeyPattern = /reply|child|sub|nested/i;
  const results = [];
  const seenIds = new Set();
  
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === 'object' && (item.body || item.text || item.comment)) {
        const itemId = item.cmtId || item.commentId || item.id || item.cmt_id;
        if (itemId && seenIds.has(itemId)) continue;
        if (itemId) seenIds.add(itemId);
        
        const comment = {
          id: itemId,
          userName: item.userName || item.user_name || item.name || '名無し',
          text: item.body || item.text || item.comment || '',
          date: item.date || item.createdAt || item.created_at || '',
          replyCount: item.replyCount || item.reply_count || 0,
          replies: [],
          reactions: {
            empathy: item.empathy || item.empathyCount || 0,
            naruhodo: item.naruhodo || item.naruhodoCount || 0,
            hmm: item.hmm || item.hmmCount || 0
          }
        };
        
        for (const key in item) {
          if (item[key] && typeof item[key] === 'object' && replyKeyPattern.test(key)) {
            const replies = findRepliesInJsonData(item[key], depth + 1);
            for (const reply of replies) {
              const replyId = reply.id;
              if (replyId && seenIds.has(replyId)) continue;
              if (replyId) seenIds.add(replyId);
              comment.replies.push(reply);
            }
          }
        }
        
        results.push(comment);
      } else {
        const childResults = findCommentsInJsonData(item, depth + 1, parentKey);
        for (const child of childResults) {
          const childId = child.id;
          if (childId && seenIds.has(childId)) continue;
          if (childId) seenIds.add(childId);
          results.push(child);
        }
      }
    }
    return results;
  }
  
  for (const key in data) {
    const childData = data[key];
    if (!childData || typeof childData !== 'object') continue;
    
    const childResults = findCommentsInJsonData(childData, depth + 1, key);
    for (const child of childResults) {
      const childId = child.id;
      if (childId && seenIds.has(childId)) continue;
      if (childId) seenIds.add(childId);
      results.push(child);
    }
  }
  
  return results;
}

function findRepliesInJsonData(data, depth) {
  if (depth === undefined) depth = 0;
  if (depth > 10 || !data || typeof data !== 'object') return [];
  
  const results = [];
  const seenIds = new Set();
  
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === 'object' && (item.body || item.text || item.comment)) {
        const itemId = item.cmtId || item.commentId || item.id || item.cmt_id;
        if (itemId && seenIds.has(itemId)) continue;
        if (itemId) seenIds.add(itemId);
        
        const reply = {
          id: itemId,
          userName: item.userName || item.user_name || item.name || '名無し',
          text: item.body || item.text || item.comment || '',
          date: item.date || item.createdAt || item.created_at || '',
          replyCount: item.replyCount || item.reply_count || 0,
          replies: [],
          reactions: {
            empathy: item.empathy || item.empathyCount || 0,
            naruhodo: item.naruhodo || item.naruhodoCount || 0,
            hmm: item.hmm || item.hmmCount || 0
          }
        };
        
        const replyKeyPattern = /reply|child|sub|nested/i;
        for (const key in item) {
          if (item[key] && typeof item[key] === 'object' && replyKeyPattern.test(key)) {
            const childReplies = findRepliesInJsonData(item[key], depth + 1);
            for (const childReply of childReplies) {
              const childReplyId = childReply.id;
              if (childReplyId && seenIds.has(childReplyId)) continue;
              if (childReplyId) seenIds.add(childReplyId);
              reply.replies.push(childReply);
            }
          }
        }
        
        results.push(reply);
      } else {
        const childResults = findRepliesInJsonData(item, depth + 1);
        for (const child of childResults) {
          const childId = child.id;
          if (childId && seenIds.has(childId)) continue;
          if (childId) seenIds.add(childId);
          results.push(child);
        }
      }
    }
    return results;
  }
  
  for (const key in data) {
    const childData = data[key];
    if (!childData || typeof childData !== 'object') continue;
    
    const childResults = findRepliesInJsonData(childData, depth + 1);
    for (const child of childResults) {
      const childId = child.id;
      if (childId && seenIds.has(childId)) continue;
      if (childId) seenIds.add(childId);
      results.push(child);
    }
  }
  
  return results;
}

function findCommentContainer(element) {
  let current = element;
  let maxDepth = 10;
  
  while (current && maxDepth > 0) {
    if (current.children && current.children.length > 2) {
      let hasParagraph = false;
      for (let i = 0; i < current.children.length; i++) {
        if (current.children[i].tagName === 'P') {
          hasParagraph = true;
          break;
        }
      }
      if (hasParagraph) return current;
    }
    current = current.parentElement;
    maxDepth--;
  }
  
  return element.parentElement;
}

function extractCommentFromDOM(container) {
  let commentText = '';
  const paragraphs = container.querySelectorAll('p');
  
  for (let i = 0; i < paragraphs.length; i++) {
    const text = paragraphs[i].textContent.trim();
    if (text.length > 10 &&
        text.indexOf('このユーザーのコメントを非表示にする') === -1 &&
        text.indexOf('このコメントを削除') === -1) {
      commentText = text;
      break;
    }
  }
  
  if (!commentText) {
    const allText = container.textContent;
    const lines = allText.split('\n').map(function(l) { return l.trim(); }).filter(function(l) { return l.length > 0; });
    
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > 20 &&
          line.indexOf('このユーザーのコメントを非表示にする') === -1 &&
          line.indexOf('このコメントを削除') === -1 &&
          line.indexOf('ログインして') === -1 &&
          line.indexOf('返信') === -1 &&
          line.indexOf('共感した') === -1 &&
          line.indexOf('なるほど') === -1 &&
          line.indexOf('うーん') === -1) {
        commentText = line;
        break;
      }
    }
  }
  
  let userName = '';
  const userNameEl = container.querySelector('[class*="userName"], [class*="UserName"], a[href*="/users/"]');
  if (userNameEl) {
    userName = userNameEl.textContent.trim();
  }
  
  let date = '';
  const dateEl = container.querySelector('time, [class*="date"], [class*="Date"], [class*="time"]');
  if (dateEl) {
    date = dateEl.textContent.trim();
  }
  
  let replyCount = 0;
  const replyEl = container.querySelector('[class*="reply"] span, [class*="Reply"] span');
  if (replyEl) {
    replyCount = parseInt(replyEl.textContent) || 0;
  }
  
  const fullText = container.textContent;
  const empathyMatch = fullText.match(/共感した\s*(\d+)/);
  const naruhodoMatch = fullText.match(/なるほど\s*(\d+)/);
  const hmmMatch = fullText.match(/うーん\s*(\d+)/);
  
  return {
    userName: userName,
    text: commentText,
    date: date,
    replyCount: replyCount,
    reactions: {
      empathy: empathyMatch ? parseInt(empathyMatch[1]) : 0,
      naruhodo: naruhodoMatch ? parseInt(naruhodoMatch[1]) : 0,
      hmm: hmmMatch ? parseInt(hmmMatch[1]) : 0
    }
  };
}

function extractCommentsFallback() {
  const comments = [];
  const fullText = document.body.textContent;
  
  const patterns = [
    /このコメントを報告する([\s\S]*?)返信\d+件/g
  ];
  
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(fullText)) !== null) {
      const block = match[1];
      const lines = block.split('\n').map(function(l) { return l.trim(); }).filter(function(l) { return l.length > 0; });
      
      let text = '';
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.length > 10 &&
            line.indexOf('このユーザーのコメントを非表示にする') === -1 &&
            line.indexOf('今後このユーザーのコメントは表示されなくなります') === -1 &&
            line.indexOf('このコメントを削除') === -1 &&
            line.indexOf('ログインして') === -1) {
          text = line;
          break;
        }
      }
      
      if (text) {
        comments.push({
          userName: '',
          text: text,
          date: '',
          replyCount: 0,
          reactions: { empathy: 0, naruhodo: 0, hmm: 0 }
        });
      }
    }
  }
  
  return comments;
}

function waitForArticleBody() {
  return new Promise((resolve) => {
    const bodySelectors = [
      '[class*="article_body"]',
      '[class*="newsBody"]',
      '[class*="articleBody"]',
      '.yahoo-article-body',
      '[class*="ArticleBody"]',
      '[class*="article-body"]',
      'article'
    ];
    
    const checkBody = () => {
      for (const sel of bodySelectors) {
        const el = document.querySelector(sel);
        if (el && el.textContent.trim().length > 50) {
          return true;
        }
      }
      return false;
    };
    
    if (checkBody()) {
      resolve(true);
      return;
    }
    
    let attempts = 0;
    const maxAttempts = 10;
    
    const interval = setInterval(() => {
      attempts++;
      if (checkBody()) {
        clearInterval(interval);
        resolve(true);
        return;
      }
      if (attempts >= maxAttempts) {
        clearInterval(interval);
        resolve(false);
      }
    }, 300);
  });
}

function extractArticleBody() {
  let title = '';
  let body = '';
  let mediaName = '';
  let publishDate = '';
  
  const titleSelectors = [
    'h1[class*="title"]',
    '[class*="newsTitle"]',
    'h1',
    '[class*="Headline"] h1',
    '[class*="headline"] h1'
  ];
  for (const sel of titleSelectors) {
    const el = document.querySelector(sel);
    if (el && el.textContent.trim().length > 0) {
      title = el.textContent.trim();
      break;
    }
  }
  
  if (!title) {
    title = document.title.replace(' - Yahoo!ニュース', '').trim();
  }
  
  const mediaEl = document.querySelector('[class*="mediaName"], [class*="newsMedia"], a[href*="/media/"], [class*="MediaName"], [class*="media_name"]');
  if (mediaEl) {
    mediaName = mediaEl.textContent.trim();
  }
  
  const timeEl = document.querySelector('time, [class*="publishDate"], [class*="date"], [class*="Date"] time, [class*="Published"]');
  if (timeEl) {
    publishDate = timeEl.textContent.trim();
  }
  
  const bodySelectors = [
    '[class*="article_body"]',
    '[class*="newsBody"]',
    '[class*="articleBody"]',
    '.yahoo-article-body',
    '[class*="ArticleBody"]',
    '[class*="article-body"]',
    '[class*="body"]',
    'article'
  ];
  
  for (const sel of bodySelectors) {
    const bodyEl = document.querySelector(sel);
    if (!bodyEl) continue;
    
    const paragraphs = bodyEl.querySelectorAll('p');
    if (paragraphs.length > 0) {
      const texts = [];
      paragraphs.forEach(function(p) {
        const text = p.textContent.trim();
        if (text.length > 0) {
          texts.push(text);
        }
      });
      if (texts.join('\n\n').length > 50) {
        body = texts.join('\n\n');
        break;
      }
    } else {
      const text = bodyEl.textContent.trim();
      if (text.length > 50) {
        body = text;
        break;
      }
    }
  }
  
  if (!body) {
    const mainEl = document.querySelector('main, [class*="article"], #article, [role="main"]');
    if (mainEl) {
      const paragraphs = mainEl.querySelectorAll('p');
      const texts = [];
      paragraphs.forEach(function(p) {
        const text = p.textContent.trim();
        if (text.length > 10) {
          texts.push(text);
        }
      });
      body = texts.join('\n\n');
    }
  }
  
  return {
    title: title,
    mediaName: mediaName,
    publishDate: publishDate,
    body: body
  };
}

function checkNextArticlePageExists() {
  const currentUrl = window.location.href;
  const currentMatch = currentUrl.match(/[?&]page=(\d+)/);
  const currentPage = currentMatch ? parseInt(currentMatch[1]) : 1;
  const baseUrl = currentUrl.replace(/[?&]page=\d+/, '').replace(/[?&]$/, '').replace(/\?$/, '');

  const links = document.querySelectorAll('a[href]');
  for (const link of links) {
    const href = link.getAttribute('href');
    if (!href) continue;
    if (href.indexOf('/comments') !== -1) continue;

    const match = href.match(/[?&]page=(\d+)/);
    if (match) {
      const pageNum = parseInt(match[1]);
      if (pageNum === currentPage + 1) {
        return { hasNext: true, nextPageUrl: baseUrl + (baseUrl.indexOf('?') !== -1 ? '&' : '?') + 'page=' + (currentPage + 1) };
      }
    }
  }

  return { hasNext: false, nextPageUrl: null };
}

function extractArticleUrlFromPickup() {
  const links = document.querySelectorAll('a[href*="/articles/"]');
  for (const link of links) {
    const href = link.getAttribute('href');
    const match = href.match(/\/articles\/([a-f0-9]+)/);
    if (match) {
      return 'https://news.yahoo.co.jp/articles/' + match[1];
    }
  }
  return null;
}
