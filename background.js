let isFetching = false;
let shouldStop = false;
let originalUrl = null;
let navigationCount = 0;
let currentArticleData = null;
let currentComments = [];
let currentArticleId = null;
let currentBaseUrl = null;
let targetTabId = null;

function sleep(ms) {
  return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

function sendMessagePromise(tabId, message, timeoutMs) {
  if (timeoutMs === undefined) timeoutMs = 60000;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Message timeout'));
      }
    }, timeoutMs);

    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutId);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      }
    });
  });
}

async function ensureContentScriptInjected(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
    await sleep(300);
  } catch (e) {
    console.warn('Content script injection failed:', e.message);
  }
}

async function sendMessageWithInjection(tabId, message) {
  try {
    return await sendMessagePromise(tabId, message);
  } catch (e) {
    // 注入してリトライ
    await ensureContentScriptInjected(tabId);
    return await sendMessagePromise(tabId, message);
  }
}

async function navigateTab(tabId, updateProperties) {
  // リスナーを先に登録してからナビゲーション開始（レースコンディション防止）
  const loadPromise = new Promise((resolve) => {
    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
  });

  await new Promise((resolve) => {
    chrome.tabs.update(tabId, updateProperties, () => resolve());
  });

  await loadPromise;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // 送信元検証: 同一拡張からのメッセージのみ処理する（sender.id === chrome.runtime.id）
  // popup.js / content.js いずれも同一拡張IDなので通過する
  if (sender.id !== chrome.runtime.id) return false;

  if (request.action === 'getStatus') {
    sendResponse({ isFetching });
    return false;
  }
  
  if (request.action === 'stopFetch') {
    if (isFetching) {
      shouldStop = true;
      sendResponse({ success: true, message: '停止処理を開始しました。現在のデータでダウンロードします。' });
    } else {
      sendResponse({ success: false, message: '取得処理は実行されていません' });
    }
    return false;
  }
  
  if (request.action === 'startFetch') {
    if (isFetching) {
      sendResponse({ success: false, message: '既に取得中です' });
      return false;
    }
    isFetching = true;
    shouldStop = false;
    navigationCount = 0;
    currentComments = [];
    currentArticleData = null;
    currentArticleId = null;
    currentBaseUrl = null;
    
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]) {
        isFetching = false;
        sendResponse({ success: false, message: 'タブが見つかりません' });
        return;
      }
      
      const tab = tabs[0];
      const url = tab.url;
      originalUrl = url;
      targetTabId = tab.id;
      
      if (request.mode === 'timeline') {
        const maxComments = request.maxComments || 30;
        const timelineMatch = url.match(/https:\/\/news\.yahoo\.co\.jp\/comment-timeline(?:\?p=(.+))?/);
        
        if (!timelineMatch) {
          isFetching = false;
          sendResponse({ success: false, message: 'タイムラインページで実行してください' });
          return;
        }
        
        const keyword = timelineMatch[1] ? decodeURIComponent(timelineMatch[1]) : null;
        fetchTimelineComments(tab.id, keyword, maxComments, sendResponse);
        return;
      }
      
      if (!url || !url.match(/https:\/\/news\.yahoo\.co\.jp\/(expert\/)?articles\/[a-f0-9]+|pickup\/\d+/)) {
        isFetching = false;
        sendResponse({ success: false, message: 'Yahoo!ニュースの記事ページで実行してください' });
        return;
      }
      
      const isPickup = url.match(/\/pickup\/\d+/);
      const isExpert = url.match(/\/expert\/articles\//);
      
      if (isPickup) {
        resolvePickupArticleUrl(tab.id, url, sendResponse);
      } else if (isExpert) {
        const articleId = url.match(/\/articles\/([a-f0-9]+)/)[1];
        const articleUrl = url.replace(/\/?(\?.*)?$/, '');
        fetchExpertArticle(tab.id, articleId, articleUrl, sendResponse);
      } else {
        const articleId = url.match(/\/articles\/([a-f0-9]+)/)[1];
        const articleUrl = url.replace(/\/?(\?.*)?$/, '').replace(/\/comments$/, '');
        const commentsUrl = articleUrl + '/comments';
        
        fetchArticleAndComments(tab.id, articleId, articleUrl, commentsUrl, sendResponse);
      }
    });
    
    return true;
  }
});

async function fetchTimelineComments(tabId, keyword, maxComments, sendResponse) {
  try {
    let timelineUrl = 'https://news.yahoo.co.jp/comment-timeline';
    if (keyword) {
      timelineUrl += '?p=' + encodeURIComponent(keyword);
    }
    
    const currentUrl = (await chrome.tabs.get(tabId)).url;
    const isOnTimelinePage = currentUrl && currentUrl.startsWith('https://news.yahoo.co.jp/comment-timeline');
    
    if (!isOnTimelinePage) {
      await navigateTab(tabId, { url: timelineUrl });
      await sleep(2000);
      navigationCount++;
      
      await ensureContentScriptInjected(tabId);
    }
    
    // タイムラインでは必ず最初に注入
    await ensureContentScriptInjected(tabId);
    
    let result;
    try {
      result = await sendMessagePromise(tabId, { action: 'extractTimelineComments' }, 30000);
    } catch (e) {
      isFetching = false;
      sendResponse({ success: false, message: 'タイムラインの読み込みに失敗しました: ' + e.message });
      return;
    }
    
    if (!result || !result.comments || result.comments.length === 0) {
      isFetching = false;
      sendResponse({ success: false, message: 'タイムラインコメントが見つかりませんでした' });
      return;
    }
    
    let allComments = result.comments;
    let scrollAttempts = 0;
    const maxScrollAttempts = 100;
    const maxNoNewCommentsAttempts = 5;
    
    while (allComments.length < maxComments && scrollAttempts < maxScrollAttempts && !shouldStop) {
      await sleep(1500);
      
      let scrollResult;
      try {
        scrollResult = await sendMessagePromise(tabId, { action: 'scrollTimelineForMore' }, 30000);
      } catch (e) {
        break;
      }
      
      try {
        await sendMessagePromise(tabId, { action: 'expandAllReplies' }, 30000);
        await sleep(800);
      } catch (e) {
        console.warn('expandAllReplies failed (scroll loop):', e.message);
      }
      
      const updatedResult = await sendMessagePromise(tabId, { action: 'extractTimelineComments' }, 30000);
      if (updatedResult && updatedResult.comments) {
        const newCount = updatedResult.comments.length;
        if (newCount > allComments.length) {
          allComments = updatedResult.comments;
          scrollAttempts = 0;
        } else {
          scrollAttempts++;
          if (scrollAttempts >= maxNoNewCommentsAttempts) break;
        }
      } else {
        scrollAttempts++;
        if (scrollAttempts >= maxNoNewCommentsAttempts) break;
      }
      
      if (allComments.length >= maxComments) break;
    }
    
    if (!shouldStop) {
      try {
        await sendMessagePromise(tabId, { action: 'expandAllReplies' }, 30000);
        await sleep(1000);
      } catch (e) {
        console.warn('expandAllReplies failed (final):', e.message);
      }
      
      try {
        const finalResult = await sendMessagePromise(tabId, { action: 'extractTimelineComments' }, 30000);
        if (finalResult && finalResult.comments) {
          allComments = finalResult.comments;
        }
      } catch (e) {
        console.warn('extractTimelineComments failed (final):', e.message);
      }
    }
    
    if (allComments.length > maxComments) {
      allComments = allComments.slice(0, maxComments);
    }
    
    downloadTimelineComments({
      keyword: keyword || 'すべて',
      comments: allComments,
      totalFetched: allComments.length
    }, sendResponse);
    
  } catch (err) {
    isFetching = false;
    sendResponse({ success: false, message: 'エラー: ' + err.message });
  }
}

function downloadTimelineComments(data, sendResponse) {
  const wasStopped = shouldStop;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  const keywordSafe = data.keyword.replace(/[^a-zA-Z0-9\u3000-\u303F\u4E00-\u9FAF\u3040-\u309F\u30A0-\u30FF]/g, '_');
  const filename = `yahoo_news_timeline_${keywordSafe}_${timestamp}.txt`;
  
  let content = `Yahoo!ニュース ヤフコメタイムライン 抽出結果\n`;
  content += `========================================\n`;
  content += `キーワード: ${data.keyword}\n`;
  content += `取得日時: ${new Date().toLocaleString('ja-JP')}\n`;
  content += `コメント件数: ${data.comments.length}件\n`;
  if (wasStopped) {
    content += `（停止ボタンにより途中終了）\n`;
  }
  content += `========================================\n\n`;
  
  content += `【タイムラインコメント】\n`;
  content += `========================================\n\n`;
  
  data.comments.forEach((comment, index) => {
    const num = index + 1;
    
    if (comment.isExpert) {
      const labelMap = { commentary: '解説', supplement: '補足', viewpoint: '見解' };
      const labelJa = labelMap[comment.label] || comment.label || 'エキスパート';
      const titleStr = comment.expertTitle ? ` ${comment.expertTitle}` : '';
      content += `[${num}] ★ ${comment.userName || '名無し'}（エキスパートコメント）【${labelJa}】${titleStr}\n`;
    } else {
      content += `[${num}] ${comment.userName || '名無し'}\n`;
    }
    content += `投稿日: ${comment.date || '不明'}\n`;
    if (comment.articleTitle) {
      content += `記事: ${comment.articleTitle}\n`;
    }
    if (comment.articleUrl) {
      content += `記事URL: ${comment.articleUrl}\n`;
    }
    content += `共感: ${comment.empathyCount || 0}, なるほど: ${comment.insightCount || 0}, うーん: ${comment.negativeCount || 0}\n`;
    if (comment.replyCount > 0) {
      content += `返信数: ${comment.replyCount}件\n`;
    }
    content += `\n${comment.text}\n`;
    content += `\n----------------------------------------\n\n`;
  });
  
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const reader = new FileReader();
  reader.onload = async function() {
    const message = wasStopped
      ? `${data.comments.length}件のタイムラインコメントをダウンロードしました（停止）`
      : `${data.comments.length}件のタイムラインコメントをダウンロードしました`;
    
    sendResponse({ success: true, message, filename });
    
    setTimeout(async () => {
      chrome.downloads.download({
        url: reader.result,
        filename: filename
      }, (downloadId) => {
        if (chrome.runtime.lastError) {
          console.error('Download failed:', chrome.runtime.lastError.message);
        }
      });
      
      isFetching = false;
      shouldStop = false;
      navigationCount = 0;
      originalUrl = null;
      currentComments = [];
      currentArticleData = null;
      currentArticleId = null;
      currentBaseUrl = null;
    }, 100);
  };
  reader.readAsDataURL(blob);
}

async function resolvePickupArticleUrl(tabId, pickupUrl, sendResponse) {
  try {
    const currentUrl = (await chrome.tabs.get(tabId)).url;
    const isOnPickupPage = currentUrl === pickupUrl || currentUrl.startsWith(pickupUrl + '?');
    
    if (!isOnPickupPage) {
      await navigateTab(tabId, { url: pickupUrl });
      await sleep(1000);
      navigationCount++;
    }
    
    let articleUrl;
    try {
      const result = await sendMessagePromise(tabId, { action: 'getArticleUrlFromPickup' });
      if (result && result.articleUrl) {
        articleUrl = result.articleUrl;
      }
    } catch (e) {
      console.warn('Failed to get article URL from pickup:', e.message);
    }
    
    if (!articleUrl) {
      isFetching = false;
      sendResponse({ success: false, message: '記事URLを取得できませんでした' });
      return;
    }
    
    const articleId = articleUrl.match(/\/articles\/([a-f0-9]+)/)[1];
    const commentsUrl = articleUrl + '/comments';
    
    fetchArticleAndComments(tabId, articleId, articleUrl, commentsUrl, sendResponse);
  } catch (err) {
    isFetching = false;
    sendResponse({ success: false, message: 'エラー: ' + err.message });
  }
}

async function fetchExpertArticle(tabId, articleId, articleUrl, sendResponse) {
  try {
    const currentUrl = (await chrome.tabs.get(tabId)).url;
    const isOnPage = currentUrl === articleUrl || currentUrl.startsWith(articleUrl + '?');
    
    if (!isOnPage) {
      await navigateTab(tabId, { url: articleUrl });
      await sleep(1500);
      navigationCount++;
    }
    
    await ensureContentScriptInjected(tabId);
    
    let articleData = { title: '', mediaName: '', publishDate: '', body: '' };
    try {
      const bodyResult = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          if (window.__ynp_extractBody) return window.__ynp_extractBody();
          return null;
        }
      });
      if (bodyResult && bodyResult[0] && bodyResult[0].result) {
        articleData = bodyResult[0].result;
      }
    } catch (e) {
      console.warn('Expert article body extraction failed:', e.message);
    }
    
    if (!articleData.body) {
      isFetching = false;
      sendResponse({ success: false, message: '記事本文を取得できませんでした' });
      return;
    }
    
    downloadExpertArticle({
      articleId,
      articleUrl,
      articleData
    }, sendResponse);
  } catch (err) {
    isFetching = false;
    sendResponse({ success: false, message: 'エラー: ' + err.message });
  }
}

function downloadExpertArticle(data, sendResponse) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  const filename = `yahoo_news_expert_${data.articleId}_${timestamp}.txt`;
  const articleData = data.articleData || {};
  
  let content = `Yahoo!ニュース エキスパート記事 抽出結果\n`;
  content += `========================================\n`;
  content += `記事ID: ${data.articleId}\n`;
  content += `記事URL: ${data.articleUrl}\n`;
  content += `記事タイトル: ${articleData.title || '不明'}\n`;
  if (articleData.mediaName) {
    content += `メディア: ${articleData.mediaName}\n`;
  }
  if (articleData.publishDate) {
    content += `公開日: ${articleData.publishDate}\n`;
  }
  content += `取得日時: ${new Date().toLocaleString('ja-JP')}\n`;
  content += `========================================\n\n`;
  
  content += `【記事本文】\n`;
  content += `----------------------------------------\n`;
  content += `${articleData.body}\n`;
  content += `----------------------------------------\n`;
  
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const reader = new FileReader();
  reader.onload = async function() {
    sendResponse({ success: true, message: 'エキスパート記事をダウンロードしました', filename });
    
    setTimeout(async () => {
      chrome.downloads.download({
        url: reader.result,
        filename: filename
      }, (downloadId) => {
        if (chrome.runtime.lastError) {
          console.error('Download failed:', chrome.runtime.lastError.message);
        }
      });
      
      if (navigationCount > 0 && originalUrl && targetTabId) {
        try {
          const tab = await chrome.tabs.get(targetTabId);
          await chrome.windows.update(tab.windowId, { focused: true });
          await chrome.tabs.update(targetTabId, { active: true });
          await sleep(500);
          await chrome.scripting.executeScript({
            target: { tabId: targetTabId },
            func: (steps) => { window.history.go(-steps); },
            args: [navigationCount]
          });
        } catch (e) {
          console.error('Failed to go back:', e);
        }
      }
      
      isFetching = false;
      shouldStop = false;
      navigationCount = 0;
      originalUrl = null;
      currentComments = [];
      currentArticleData = null;
      currentArticleId = null;
      currentBaseUrl = null;
    }, 100);
  };
  reader.readAsDataURL(blob);
}

async function fetchArticleAndComments(tabId, articleId, articleUrl, commentsUrl, sendResponse) {
  console.log('[fetchArticleAndComments] articleId=' + articleId + ' articleUrl=' + articleUrl + ' commentsUrl=' + commentsUrl);
  let articleData = { title: '', mediaName: '', publishDate: '', body: '' };
  currentArticleId = articleId;
  currentBaseUrl = commentsUrl;
  
  try {
    const currentUrl = (await chrome.tabs.get(tabId)).url;
    const isOnArticlePage = currentUrl === articleUrl || currentUrl.startsWith(articleUrl + '?');
    
    if (!isOnArticlePage) {
      await navigateTab(tabId, { url: articleUrl });
      await sleep(1000);
      navigationCount++;
    }
    
    if (shouldStop) {
      downloadComments({
        articleId,
        articleUrl: articleUrl,
        articleData: articleData,
        comments: currentComments
      }, sendResponse);
      return;
    }
    
    try {
      const bodyResult = await sendMessagePromise(tabId, { action: 'getArticleBody' });
      if (bodyResult && bodyResult.body) {
        articleData = bodyResult.body;
        currentArticleData = articleData;
      }
      
      let articlePageNum = 1;
      const maxArticlePages = 20;
      while (articlePageNum < maxArticlePages && !shouldStop) {
        let nextInfo;
        try {
          nextInfo = await sendMessagePromise(tabId, { action: 'checkNextArticlePage' });
        } catch (e) {
          nextInfo = { hasNext: false };
        }
        
        if (!nextInfo || !nextInfo.hasNext) break;
        
        const nextPageUrl = nextInfo.nextPageUrl;
        await navigateTab(tabId, { url: nextPageUrl });
        await sleep(1000);
        navigationCount++;
        articlePageNum++;
        
        try {
          const pageResult = await sendMessagePromise(tabId, { action: 'getArticleBody' });
          if (pageResult && pageResult.body && pageResult.body.body) {
            articleData.body = articleData.body + '\n\n' + pageResult.body.body;
            currentArticleData = articleData;
          }
        } catch (e) {
          console.warn('getArticleBody failed (article page):', e.message);
        }
      }
    } catch (e) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      });
      await sleep(500);
      
      try {
        const bodyResult = await sendMessagePromise(tabId, { action: 'getArticleBody' });
        if (bodyResult && bodyResult.body) {
          articleData = bodyResult.body;
          currentArticleData = articleData;
        }
      } catch (e2) {
        console.warn('getArticleBody failed (retry):', e2.message);
      }
    }
  } catch (e) {
    isFetching = false;
  }

  fetchAllPages(tabId, articleId, commentsUrl, 1, [], articleData, sendResponse);
}

async function fetchAllPages(tabId, articleId, baseUrl, pageNum, allComments, articleData, sendResponse) {
  let currentPage = pageNum;
  
  console.log('[fetchAllPages] START: articleId=' + articleId + ' baseUrl=' + baseUrl + ' pageNum=' + pageNum);
  
  while (true) {
    if (shouldStop) {
      console.log('[fetchAllPages] shouldStop=true');
      downloadComments({
        articleId,
        articleUrl: baseUrl.replace('/comments', ''),
        articleData: currentArticleData || articleData,
        comments: currentComments
      }, sendResponse);
      return;
    }
    
    const pageUrl = currentPage === 1 ? baseUrl : baseUrl + '?page=' + currentPage;
    console.log('[fetchAllPages] Page ' + currentPage + ' -> ' + pageUrl);
    
    try {
      await navigateTab(tabId, { url: pageUrl });
      await sleep(1500);
      navigationCount++;
      
      const actualUrl = (await chrome.tabs.get(tabId)).url;
      console.log('[fetchAllPages] actualUrl: ' + actualUrl);
      
      let result = null;
      try {
        console.log('[fetchAllPages] executeScript extractComments...');
        const execResult = await chrome.scripting.executeScript({
          target: { tabId },
          func: async (articleId) => {
            if (window.__ynp_extractComments) {
              return await window.__ynp_extractComments(articleId);
            }
            return null;
          },
          args: [articleId]
        });
        if (execResult && execResult[0] && execResult[0].result) {
          result = execResult[0].result;
          console.log('[fetchAllPages] extract result: ' + (result.comments ? result.comments.length + ' comments' : 'null'));
        }
      } catch (e) {
        console.log('[fetchAllPages] extract error: ' + e.message);
      }
      
      if (result && result.comments) {
        allComments = allComments.concat(result.comments);
        currentComments = allComments;
      }
      
      if (shouldStop) {
        downloadComments({
          articleId,
          articleUrl: baseUrl.replace('/comments', ''),
          articleData: currentArticleData || articleData,
          comments: currentComments
        }, sendResponse);
        return;
      }
      
      let hasNext = false;
      try {
        console.log('[fetchAllPages] executeScript checkNextPage...');
        const checkExecResult = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            if (window.__ynp_checkNextPage) {
              return window.__ynp_checkNextPage();
            }
            return false;
          }
        });
        if (checkExecResult && checkExecResult[0]) {
          hasNext = checkExecResult[0].result;
        }
        console.log('[fetchAllPages] checkNextPage hasNext=' + hasNext);
      } catch (e) {
        console.log('[fetchAllPages] checkNextPage error: ' + e.message);
        hasNext = false;
      }
      
      if (hasNext && currentPage < 100) {
        console.log('[fetchAllPages] navigating to page ' + (currentPage + 1));
        await sleep(800);
        currentPage++;
        continue;
      }
      
      console.log('[fetchAllPages] done, ' + allComments.length + ' comments');
      break;
    } catch (err) {
      isFetching = false;
      sendResponse({ success: false, message: 'エラー: ' + err.message });
      return;
    }
  }
  
  if (allComments.length > 0) {
    if (!articleData.title) {
      try {
        const titleResult = await sendMessagePromise(tabId, { action: 'getArticleTitle' });
        if (titleResult && titleResult.title) {
          articleData.title = titleResult.title;
        }
      } catch (e) {
        console.warn('getArticleTitle failed:', e.message);
      }
    }
    
    downloadComments({
      articleId,
      articleUrl: baseUrl.replace('/comments', ''),
      articleData: articleData,
      comments: allComments
    }, sendResponse);
  } else {
    isFetching = false;
    sendResponse({ success: false, message: 'コメントが見つかりませんでした' });
  }
}

function downloadComments(data, sendResponse) {
  const wasStopped = shouldStop;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  const filename = `yahoo_news_comments_${data.articleId}_${timestamp}.txt`;
  const articleData = data.articleData || {};
  
  let content = `Yahoo!ニュース 抽出結果\n`;
  content += `========================================\n`;
  content += `記事ID: ${data.articleId}\n`;
  content += `記事URL: ${data.articleUrl}\n`;
  content += `記事タイトル: ${articleData.title || '不明'}\n`;
  if (articleData.mediaName) {
    content += `メディア: ${articleData.mediaName}\n`;
  }
  if (articleData.publishDate) {
    content += `公開日: ${articleData.publishDate}\n`;
  }
  content += `取得日時: ${new Date().toLocaleString('ja-JP')}\n`;
  content += `コメント件数: ${data.comments.length}件\n`;
  if (wasStopped) {
    content += `（停止ボタンにより途中終了）\n`;
  }
  content += `========================================\n\n`;
  
  content += `【記事本文】\n`;
  content += `----------------------------------------\n`;
  if (articleData.body) {
    content += `${articleData.body}\n`;
  } else {
    content += `（記事本文を取得できませんでした）\n`;
  }
  content += `----------------------------------------\n\n`;
  
  content += `【コメント】\n`;
  content += `========================================\n\n`;
  
  function formatComment(comment, index, depth) {
    const prefix = depth > 0 ? '  '.repeat(depth) + '└ ' : '';
    let output = '';
    if (comment.isExpert) {
      const labelMap = { commentary: '解説', supplement: '補足', viewpoint: '見解' };
      const labelJa = labelMap[comment.label] || comment.label || 'エキスパート';
      const titleStr = comment.expertTitle ? ` ${comment.expertTitle}` : '';
      output += `[${index}] ${prefix}★ ${comment.userName || '名無し'}（エキスパートコメント）【${labelJa}】${titleStr}\n`;
    } else {
      output += `[${index}] ${prefix}${comment.userName || '名無し'}\n`;
    }
    output += `${prefix}投稿日: ${comment.date || '不明'}\n`;
    output += `${prefix}${comment.text}\n`;
    if (comment.replyCount > 0) {
      output += `${prefix}返信: ${comment.replyCount}件\n`;
    }
    if (comment.reactions) {
      const reactions = [];
      if (comment.reactions.empathy > 0) reactions.push(`共感: ${comment.reactions.empathy}`);
      if (comment.reactions.naruhodo > 0) reactions.push(`なるほど: ${comment.reactions.naruhodo}`);
      if (comment.reactions.hmm > 0) reactions.push(`うーん: ${comment.reactions.hmm}`);
      if (reactions.length > 0) {
        output += `${prefix}リアクション: ${reactions.join(', ')}\n`;
      }
    }
    output += `\n`;
    
    if (comment.replies && comment.replies.length > 0) {
      comment.replies.forEach((reply, replyIndex) => {
        output += formatComment(reply, `${index}-${replyIndex + 1}`, depth + 1);
      });
    }
    
    return output;
  }
  
  let commentIndex = 1;
  data.comments.forEach((comment) => {
    content += formatComment(comment, commentIndex, 0);
    commentIndex++;
  });
  
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const reader = new FileReader();
  reader.onload = async function() {
    const message = wasStopped 
      ? `${data.comments.length}件のコメントをダウンロードしました（停止）`
      : `${data.comments.length}件のコメントをダウンロードしました`;
    
    sendResponse({ success: true, message, filename });
    
    setTimeout(async () => {
      chrome.downloads.download({
        url: reader.result,
        filename: filename
      }, (downloadId) => {
        if (chrome.runtime.lastError) {
          console.error('Download failed:', chrome.runtime.lastError.message);
        }
      });
      
      if (navigationCount > 0 && originalUrl && targetTabId) {
        try {
          const tab = await chrome.tabs.get(targetTabId);
          await chrome.windows.update(tab.windowId, { focused: true });
          await chrome.tabs.update(targetTabId, { active: true });
          await sleep(500);
          await chrome.scripting.executeScript({
            target: { tabId: targetTabId },
            func: (steps) => { window.history.go(-steps); },
            args: [navigationCount]
          });
        } catch (e) {
          console.error('Failed to go back:', e);
        }
      }
      
      isFetching = false;
      shouldStop = false;
      navigationCount = 0;
      originalUrl = null;
      currentComments = [];
      currentArticleData = null;
      currentArticleId = null;
      currentBaseUrl = null;
    }, 100);
  };
  reader.readAsDataURL(blob);
}
