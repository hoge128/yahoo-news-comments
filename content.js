if (!window.__ynp_contentScriptLoaded) {
window.__ynp_contentScriptLoaded = true;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // 送信元検証: 同一拡張からのメッセージのみ処理する
  if (sender.id !== chrome.runtime.id) return false;

  if (request.action === 'getArticleTitle') {
    const title = document.title.replace('のコメント一覧 - Yahoo!ニュース', '').trim();
    sendResponse({ title });
    return false;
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
  
  if (request.action === 'extractTimelineComments') {
    waitForTimelineComments().then(async (count) => {
      await expandTimelineText();
      const comments = extractTimelineComments();
      sendResponse({ comments, count });
    });
    return true;
  }
  
  if (request.action === 'scrollTimelineForMore') {
    scrollTimelineForMore().then((newCount) => {
      const comments = extractTimelineComments();
      sendResponse({ comments, newCount });
    });
    return true;
  }
  
  if (request.action === 'expandAllReplies') {
    expandAllReplies().then((count) => {
      sendResponse({ expandedCount: count });
    });
    return true;
  }
});

} // end __ynp_contentScriptLoaded guard

function checkNextPageExists() {
  const articlePath = window.location.pathname;
  const nextLinks = document.querySelectorAll('a, button');
  for (const el of nextLinks) {
    const text = el.textContent.trim();
    if (text === '次へ') {
      const href = el.getAttribute('href') || '';
      const pass = el.tagName !== 'A' || href.includes(articlePath);
      if (!pass) continue;
      return true;
    }
  }
  return false;
}

async function extractCommentsWithReplies(articleId) {
  const commentSection = document.querySelector('#comment-main') || document;
  const replyButtons = commentSection.querySelectorAll('button, [role="button"], a');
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
    } catch (e) {
      console.warn('Failed to click reply button:', e.message);
    }
  }
  
  if (buttonsToClick.length > 0) {
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  
  const result = extractCommentsData(articleId);
  
  if (result && result.comments) {
    const replyAreaSelector = 'div[class*="sc-1uamfby"], div[class*="HtRNg"]';
    const commentLis = commentSection.querySelectorAll('li.sc-169yn8p-0, li[class*="iERLZJ"]');
    
    for (const li of commentLis) {
      const cmtEl = li.querySelector('[data-cl-params*="cmt_id"]');
      if (!cmtEl) continue;
      const params = cmtEl.getAttribute('data-cl-params') || '';
      const cmtMatch = params.match(/cmt_id:([^;]+)/);
      if (!cmtMatch) continue;
      const parentId = cmtMatch[1];
      
      const parentComment = result.comments.find(c => c.id === parentId);
      if (!parentComment) continue;
      
      const replyArea = li.querySelector(replyAreaSelector);
      if (!replyArea) continue;
      
      const replyLis = replyArea.querySelectorAll('li[class*="sc-1v245k1"]');
      for (const replyLi of replyLis) {
        const replyArticle = replyLi.querySelector('article');
        if (!replyArticle) continue;
        
        const nameEl = replyArticle.querySelector('h2, [class*="userName"], a[href*="/users/"]');
        const name = nameEl ? nameEl.textContent.trim() : '';
        
        const pEl = replyArticle.querySelector('p');
        const text = pEl ? pEl.textContent.trim() : '';
        
        const timeEl = replyArticle.querySelector('time');
        const date = timeEl ? timeEl.textContent.trim() : '';
        
        if (!text) continue;
        
        const replyIdEl = replyArticle.querySelector('[data-cl-params*="cmt_id"]');
        let replyId = '';
        if (replyIdEl) {
          const rParams = replyIdEl.getAttribute('data-cl-params') || '';
          const rMatch = rParams.match(/cmt_id:([^;]+)/);
          if (rMatch) replyId = rMatch[1];
        }
        
        const empathyMatch = replyArticle.textContent.match(/共感した\s*(\d+)/);
        const naruhodoMatch = replyArticle.textContent.match(/なるほど\s*(\d+)/);
        const hmmMatch = replyArticle.textContent.match(/うーん\s*(\d+)/);
        
        parentComment.replies.push({
          id: replyId,
          userName: name,
          text: text,
          date: date,
          replyCount: 0,
          replies: [],
          isExpert: false,
          expertTitle: '',
          label: '',
          reactions: {
            empathy: empathyMatch ? parseInt(empathyMatch[1]) : 0,
            naruhodo: naruhodoMatch ? parseInt(naruhodoMatch[1]) : 0,
            hmm: hmmMatch ? parseInt(hmmMatch[1]) : 0
          }
        });
      }
    }
  }
  
  return result;
}

function extractPreloadedState() {
  if (window.__PRELOADED_STATE__) {
    return window.__PRELOADED_STATE__;
  }
  const scripts = document.querySelectorAll('script');
  for (const script of scripts) {
    const text = script.textContent || '';
    const marker = 'window.__PRELOADED_STATE__';
    const idx = text.indexOf(marker);
    if (idx === -1) continue;
    const jsonStart = text.indexOf('{', idx);
    if (jsonStart === -1) continue;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = jsonStart; i < text.length; i++) {
      const ch = text[i];
      if (escape) { escape = false; continue; }
      if (ch === '\\') { escape = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === '{') depth++;
      if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.substring(jsonStart, i + 1));
          } catch (e) {
            console.warn('Failed to parse __PRELOADED_STATE__:', e.message);
            return null;
          }
        }
      }
    }
  }
  return null;
}

function mergeRepliesFromDOM(commentSection, comments) {
  const replyAreaSelector = 'div[class*="sc-1uamfby"], div[class*="HtRNg"]';
  const commentLis = commentSection.querySelectorAll('li.sc-169yn8p-0, li[class*="iERLZJ"]');
  
  for (const li of commentLis) {
    const cmtEl = li.querySelector('[data-cl-params*="cmt_id"]');
    if (!cmtEl) continue;
    const params = cmtEl.getAttribute('data-cl-params') || '';
    const cmtMatch = params.match(/cmt_id:([^;]+)/);
    if (!cmtMatch) continue;
    const parentId = cmtMatch[1];
    
    const parentComment = comments.find(c => c.id === parentId);
    if (!parentComment) continue;
    
    const replyArea = li.querySelector(replyAreaSelector);
    if (!replyArea) continue;
    
    const replyLis = replyArea.querySelectorAll('li[class*="sc-1v245k1"]');
    for (const replyLi of replyLis) {
      const replyArticle = replyLi.querySelector('article');
      if (!replyArticle) continue;
      
      const nameEl = replyArticle.querySelector('h2');
      const name = nameEl ? nameEl.textContent.trim() : '';
      const pEl = replyArticle.querySelector('p');
      const text = pEl ? pEl.textContent.trim() : '';
      const timeEl = replyArticle.querySelector('time');
      const date = timeEl ? timeEl.textContent.trim() : '';
      
      if (!text) continue;
      
      const replyIdEl = replyArticle.querySelector('[data-cl-params*="cmt_id"]');
      let replyId = '';
      if (replyIdEl) {
        const rParams = replyIdEl.getAttribute('data-cl-params') || '';
        const rMatch = rParams.match(/cmt_id:([^;]+)/);
        if (rMatch) replyId = rMatch[1];
      }
      
      if (parentComment.replies.some(r => r.id === replyId && replyId)) continue;
      
      const empathyMatch = replyArticle.textContent.match(/共感した\s*(\d+)/);
      const naruhodoMatch = replyArticle.textContent.match(/なるほど\s*(\d+)/);
      const hmmMatch = replyArticle.textContent.match(/うーん\s*(\d+)/);
      
      parentComment.replies.push({
        id: replyId,
        userName: name,
        text: text,
        date: date,
        replyCount: 0,
        replies: [],
        isExpert: false,
        expertTitle: '',
        label: '',
        reactions: {
          empathy: empathyMatch ? parseInt(empathyMatch[1]) : 0,
          naruhodo: naruhodoMatch ? parseInt(naruhodoMatch[1]) : 0,
          hmm: hmmMatch ? parseInt(hmmMatch[1]) : 0
        }
      });
    }
  }
}

function extractCommentsData(articleId) {
  const comments = [];
  const commentSection = document.querySelector('#comment-main') || document;

  const preloaded = extractPreloadedState();
  if (preloaded) {
    const found = findCommentsInJsonData(preloaded, 0, '', articleId);
    if (found.length > 0) {
      mergeRepliesFromDOM(commentSection, found);
      return buildResult(articleId, found);
    }
  }

  const jsonScripts = commentSection.querySelectorAll('script[type="application/json"]');
  for (const script of jsonScripts) {
    try {
      const data = JSON.parse(script.textContent);
      const found = findCommentsInJsonData(data, 0, '', articleId);
      if (found.length > 0) {
        mergeRepliesFromDOM(commentSection, found);
        return buildResult(articleId, found);
      }
    } catch (e) {
      console.warn('Failed to parse JSON script:', e.message);
    }
  }
  
  const commentLis = commentSection.querySelectorAll('li.sc-169yn8p-0, li[class*="iERLZJ"]');
  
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

function findCommentsInJsonData(data, depth, parentKey, articleId) {
  if (depth === undefined) depth = 0;
  if (parentKey === undefined) parentKey = '';
  if (depth > 10 || !data || typeof data !== 'object') return [];
  
  const replyKeyPattern = /reply|child|sub|nested/i;
  const results = [];
  const seenIds = new Set();
  
  function matchesArticleId(obj) {
    if (!articleId || !obj) return true;
    const aid = obj.articleId || obj.article_id || obj.shannonId || obj.shannon_id || '';
    if (aid && aid !== articleId) return false;
    return true;
  }
  
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === 'object' && (item.body || item.text || item.comment)) {
        if (!matchesArticleId(item)) continue;
        const itemId = item.cmtId || item.commentId || item.id || item.cmt_id;
        if (itemId && seenIds.has(itemId)) continue;
        if (itemId) seenIds.add(itemId);
        
        const isExpert = !!(item.commentator || item.propertyId === 'news_commentator');
        const comment = {
          id: itemId,
          userName: item.userName || item.user_name || item.name || '名無し',
          text: item.body || item.text || item.comment || '',
          date: item.date || item.postDate || item.createdAt || item.created_at || '',
          replyCount: item.replyCount ?? item.reply_count ?? (item.reply && item.reply.totalResults) ?? 0,
          replies: [],
          isExpert: isExpert,
          expertTitle: isExpert && item.commentator ? item.commentator.title || '' : '',
          label: item.label || '',
          reactions: {
            empathy: item.empathy || item.empathyCount || (isExpert ? item.thumbsUpCount || 0 : 0),
            naruhodo: item.naruhodo || item.naruhodoCount || item.insightCount || 0,
            hmm: item.hmm || item.hmmCount || item.negativeCount || 0
          }
        };
        
        for (const key in item) {
          if (item[key] && typeof item[key] === 'object' && replyKeyPattern.test(key)) {
            const replies = findCommentsInJsonData(item[key], depth + 1, '', articleId);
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
        const childResults = findCommentsInJsonData(item, depth + 1, parentKey, articleId);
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
  
  if (!matchesArticleId(data)) return [];
  
  for (const key in data) {
    const childData = data[key];
    if (!childData || typeof childData !== 'object') continue;
    
    const childResults = findCommentsInJsonData(childData, depth + 1, key, articleId);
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
  let fallback = null;
  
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
      if (!fallback) fallback = current;
    }
    current = current.parentElement;
    maxDepth--;
  }
  
  return fallback || element.parentElement || element;
}

function extractCommentFromDOM(container) {
  let commentText = '';
  const paragraphs = container.querySelectorAll('p');
  
  for (let i = 0; i < paragraphs.length; i++) {
    const text = paragraphs[i].textContent.trim();
    if (text.length > 0 &&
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
      if (line.length > 0 &&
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
  const commentSection = document.querySelector('#comment-main');
  const fullText = commentSection ? commentSection.textContent : document.body.textContent;
  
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
        if (line.length > 0 &&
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

function extractArticleBody() {
  let title = '';
  let body = '';
  let mediaName = '';
  let publishDate = '';
  
  const titleSelectors = [
    'h1[class*="title"]',
    '[class*="newsTitle"]',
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
    const articleEl = document.querySelector('article');
    if (articleEl) {
      const h1 = articleEl.querySelector('h1');
      if (h1 && h1.textContent.trim().length > 0) {
        title = h1.textContent.trim();
      }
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
    
    const targetEl = sel === 'article' ? bodyEl.querySelector('div') || bodyEl : bodyEl;
    const paragraphs = targetEl.querySelectorAll('p');
    if (paragraphs.length > 0) {
      const texts = [];
      paragraphs.forEach(function(p) {
        if (p.closest('[class*="sc-1qp4hwq"]')) return;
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
      const text = targetEl.textContent.trim();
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
  const articlePath = window.location.pathname;

  const links = document.querySelectorAll('a[href]');
  for (const link of links) {
    const href = link.getAttribute('href');
    if (!href) continue;
    if (href.indexOf('/comments') !== -1) continue;
    if (!href.includes(articlePath)) continue;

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
function waitForTimelineComments() {
  return new Promise((resolve) => {
    const checkComments = () => {
      const commentItems = document.querySelectorAll('div[class*="sc-15ry9ww-0"]');
      if (commentItems.length > 0) {
        return commentItems.length;
      }
      return 0;
    };
    
    let count = checkComments();
    if (count > 0) {
      resolve(count);
      return;
    }
    
    let attempts = 0;
    const maxAttempts = 30;
    
    const interval = setInterval(() => {
      attempts++;
      count = checkComments();
      if (count > 0) {
        clearInterval(interval);
        resolve(count);
        return;
      }
      if (attempts >= maxAttempts) {
        clearInterval(interval);
        resolve(0);
      }
    }, 500);
  });
}

function scrollTimelineForMore() {
  return new Promise((resolve) => {
    const beforeCount = document.querySelectorAll('div[class*="sc-15ry9ww-0"]').length;
    
    // 最後のコメント要素を取得
    const comments = document.querySelectorAll('div[class*="sc-15ry9ww-0"]');
    const lastComment = comments[comments.length - 1];
    
    if (lastComment) {
      // 最後の要素までスクロールして表示させる
      lastComment.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
    
    // さらにページ最下部へ
    setTimeout(() => {
      document.documentElement.scrollTop = document.documentElement.scrollHeight;
      document.body.scrollTop = document.body.scrollHeight;
      
      // 最後の要素を再度表示させる
      if (lastComment) {
        setTimeout(() => {
          lastComment.scrollIntoView({ block: 'end' });
        }, 300);
      }
      
      setTimeout(() => {
        const afterCount = document.querySelectorAll('div[class*="sc-15ry9ww-0"]').length;
        resolve(afterCount - beforeCount);
      }, 2000);
    }, 500);
  });
}

async function expandAllReplies() {
    let expandedCount = 0;
    let hasMore = true;
    let attempts = 0;
    const maxAttempts = 30;
    const batchSize = 5;
    
    while (hasMore && attempts < maxAttempts) {
      attempts++;
      
      const moreButtons = Array.from(document.querySelectorAll('button')).filter(btn => {
        const text = btn.textContent.trim();
        return text.includes('もっと見る') || text.includes('返信をもっと見る');
      });
      
      if (moreButtons.length === 0) {
        hasMore = false;
        break;
      }
      
      const batch = moreButtons.slice(0, batchSize);
      for (const btn of batch) {
        try {
          btn.click();
          expandedCount++;
          await new Promise(r => setTimeout(r, 200));
        } catch (e) {
          console.warn('Failed to expand reply:', e.message);
        }
      }
      
      await new Promise(r => setTimeout(r, 1500));
    }
    
    return expandedCount;
}

async function expandTimelineText() {
  const commentItems = document.querySelectorAll('div[class*="sc-15ry9ww-0"]');
  for (const div of commentItems) {
    const buttons = div.querySelectorAll('button');
    for (const btn of buttons) {
      if (btn.textContent.trim() === 'もっと見る') {
        try {
          btn.click();
          await new Promise(r => setTimeout(r, 200));
        } catch (e) { /* ignore */ }
      }
    }
  }
  await new Promise(r => setTimeout(r, 300));
}

function extractTimelineComments() {
  const comments = [];
  const seenIds = new Set();
  
  const commentItems = document.querySelectorAll('div[class*="sc-15ry9ww-0"]');
  
  commentItems.forEach((div) => {
    const userNameEl = div.querySelector('a[href*="/users/"]');
    const userName = userNameEl ? userNameEl.textContent.trim() : '名無し';
    
    const timeEl = div.querySelector('time a, time');
    const date = timeEl ? timeEl.textContent.trim() : '';
    
    let commentId = '';
    const timeLink = div.querySelector('time a[href*="/comments/"]');
    if (timeLink) {
      const href = timeLink.getAttribute('href');
      const match = href.match(/\/comments\/([a-f0-9-]+)/);
      if (match) {
        commentId = match[1];
      }
    }
    
    if (!commentId) {
      const allLinks = div.querySelectorAll('a[href*="/comments/"]');
      for (const link of allLinks) {
        const href = link.getAttribute('href');
        const match = href.match(/\/comments\/([a-f0-9-]+)/);
        if (match) {
          commentId = match[1];
          break;
        }
      }
    }
    
    if (commentId && seenIds.has(commentId)) return;
    if (commentId) seenIds.add(commentId);
    
    const textEl = div.querySelector('p[class*="sc-6rb72h-2"]');
    const text = textEl ? textEl.textContent.trim() : '';
    
    if (!text) return;
    
    let articleTitle = '';
    let articleUrl = '';
    
    const articleCard = div.querySelector('article a[href*="/articles/"]');
    if (articleCard) {
      const href = articleCard.getAttribute('href');
      if (href && href.match(/\/articles\/[a-f0-9]+/)) {
        articleUrl = href.startsWith('http') ? href : 'https://news.yahoo.co.jp' + href;
        const titleEl = articleCard.querySelector('p[class*="sc-1wqxfcw-0"]');
        if (titleEl) {
          articleTitle = titleEl.textContent.trim();
        }
      }
    }
    
    if (!articleTitle || !articleUrl) {
      const articleLink = div.querySelector('a[href*="/articles/"]');
      if (articleLink) {
        const href = articleLink.getAttribute('href');
        if (href && href.match(/\/articles\/[a-f0-9]+/)) {
          articleUrl = href.startsWith('http') ? href : 'https://news.yahoo.co.jp' + href;
          if (!articleTitle) {
            articleTitle = articleLink.textContent.trim();
          }
        }
      }
    }
    
    let empathyCount = 0;
    let insightCount = 0;
    let negativeCount = 0;
    const fullText = div.textContent;
    const empathyMatch = fullText.match(/共感した?\s*(\d+)/);
    const insightMatch = fullText.match(/なるほど\s*(\d+)/);
    const negativeMatch = fullText.match(/うーん\s*(\d+)/);
    if (empathyMatch) empathyCount = parseInt(empathyMatch[1]);
    if (insightMatch) insightCount = parseInt(insightMatch[1]);
    if (negativeMatch) negativeCount = parseInt(negativeMatch[1]);
    
    let replyCount = 0;
    const replyMatch = fullText.match(/返信\s*(\d+)\s*件/);
    if (replyMatch) replyCount = parseInt(replyMatch[1]);
    
    comments.push({
      id: commentId,
      userName,
      text,
      date,
      articleTitle,
      articleUrl,
      empathyCount,
      insightCount,
      negativeCount,
      replyCount
    });
  });
  
  return comments;
}

window.__ynp_extractComments = async function(articleId) {
  return extractCommentsWithReplies(articleId);
};

window.__ynp_checkNextPage = function() {
  return checkNextPageExists();
};

window.__ynp_extractBody = function() {
  return extractArticleBody();
};
