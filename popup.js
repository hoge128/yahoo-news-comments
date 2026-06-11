document.addEventListener('DOMContentLoaded', () => {
  const fetchButton = document.getElementById('fetchButton');
  const stopButton = document.getElementById('stopButton');
  const statusEl = document.getElementById('status');
  const modeInfoEl = document.getElementById('modeInfo');
  const articleInfoEl = document.getElementById('articleInfo');
  const messageEl = document.getElementById('message');
  const countSelector = document.getElementById('countSelector');
  const commentCount = document.getElementById('commentCount');
  
  let isTimelineMode = false;
  
  // 保存された件数を復元
  const savedCount = localStorage.getItem('commentCount');
  if (savedCount) {
    commentCount.value = savedCount;
  }
  
  // 件数選択が変更されたら保存
  commentCount.addEventListener('change', () => {
    localStorage.setItem('commentCount', commentCount.value);
  });
  
  checkCurrentTab();
  checkFetchingStatus();
  checkVersion();
  
  fetchButton.addEventListener('click', () => {
    const maxComments = isTimelineMode ? parseInt(commentCount.value) : undefined;
    
    fetchButton.disabled = true;
    fetchButton.innerHTML = '<span class="loading"></span>取得中...';
    stopButton.style.display = 'block';
    statusEl.textContent = '取得中...';
    statusEl.className = 'status-value';
    hideMessage();
    
    const message = { action: 'startFetch' };
    if (isTimelineMode) {
      message.mode = 'timeline';
      message.maxComments = maxComments;
    }
    
    chrome.runtime.sendMessage(message, (response) => {
      fetchButton.disabled = false;
      fetchButton.innerHTML = isTimelineMode ? 'タイムラインコメントを取得してダウンロード' : 'コメントを取得してダウンロード';
      stopButton.style.display = 'none';
      
      if (chrome.runtime.lastError) {
        statusEl.textContent = 'エラー';
        statusEl.className = 'status-value error';
        showMessage(chrome.runtime.lastError.message, 'error');
        return;
      }
      
      if (response && response.success) {
        statusEl.textContent = '完了';
        statusEl.className = 'status-value success';
        showMessage(response.message, 'success');
        window.close();
      } else {
        statusEl.textContent = '失敗';
        statusEl.className = 'status-value error';
        showMessage(response ? response.message : '不明なエラー', 'error');
      }
    });
  });
  
  stopButton.addEventListener('click', () => {
    stopButton.disabled = true;
    stopButton.innerHTML = '<span class="loading"></span>停止中...';
    statusEl.textContent = '停止中...';
    
    chrome.runtime.sendMessage({ action: 'stopFetch' }, (response) => {
      stopButton.disabled = false;
      stopButton.innerHTML = '停止';
      
      if (chrome.runtime.lastError) {
        showMessage('停止処理でエラーが発生しました', 'error');
        return;
      }
      
      if (response && response.success) {
        showMessage(response.message, 'info');
      }
    });
  });
  
  function checkFetchingStatus() {
    chrome.runtime.sendMessage({ action: 'getStatus' }, (response) => {
      if (chrome.runtime.lastError) return;
      
      if (response && response.isFetching) {
        fetchButton.disabled = true;
        fetchButton.innerHTML = '<span class="loading"></span>取得中...';
        stopButton.style.display = 'block';
        statusEl.textContent = '取得中...';
        statusEl.className = 'status-value';
      }
    });
  }
  
  function checkCurrentTab() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]) {
        modeInfoEl.textContent = 'エラー';
        modeInfoEl.className = 'status-value error';
        articleInfoEl.textContent = 'タブが見つかりません';
        articleInfoEl.className = 'status-value error';
        fetchButton.disabled = true;
        return;
      }
      
      const url = tabs[0].url;
      
      if (!url) {
        modeInfoEl.textContent = 'エラー';
        modeInfoEl.className = 'status-value error';
        articleInfoEl.textContent = 'URLを取得できません';
        articleInfoEl.className = 'status-value error';
        fetchButton.disabled = true;
        return;
      }
      
      const timelineMatch = url.match(/https:\/\/news\.yahoo\.co\.jp\/comment-timeline(?:\?p=(.+))?/);
      
      if (timelineMatch) {
        isTimelineMode = true;
        const keyword = timelineMatch[1] ? decodeURIComponent(timelineMatch[1]) : 'すべて';
        
        modeInfoEl.textContent = 'タイムライン';
        modeInfoEl.className = 'status-value success';
        articleInfoEl.textContent = keyword;
        articleInfoEl.className = 'status-value';
        
        countSelector.classList.remove('hidden');
        fetchButton.innerHTML = 'タイムラインコメントを取得してダウンロード';
        
        statusEl.textContent = 'タイムラインページ';
        statusEl.className = 'status-value success';
        return;
      }
      
      isTimelineMode = false;
      countSelector.classList.add('hidden');
      fetchButton.innerHTML = 'コメントを取得してダウンロード';
      
      const isExpert = url.match(/\/expert\/articles\//);
      
      if (!url.match(/https:\/\/news\.yahoo\.co\.jp\/(expert\/)?articles\/[a-f0-9]+|pickup\/\d+/)) {
        modeInfoEl.textContent = '非対応';
        modeInfoEl.className = 'status-value error';
        articleInfoEl.textContent = 'Yahoo!ニュース記事を開いてください';
        articleInfoEl.className = 'status-value error';
        fetchButton.disabled = true;
        return;
      }
      
      if (isExpert) {
        modeInfoEl.textContent = 'エキスパート記事';
        modeInfoEl.className = 'status-value success';
        fetchButton.innerHTML = '記事本文を取得してダウンロード';
      } else {
        modeInfoEl.textContent = '記事コメント';
        modeInfoEl.className = 'status-value';
      }
      
      let articleId;
      const isPickup = url.match(/\/pickup\/(\d+)/);
      if (url.match(/\/articles\/([a-f0-9]+)/)) {
        articleId = url.match(/\/articles\/([a-f0-9]+)/)[1];
      } else if (isPickup) {
        articleId = 'pickup/' + isPickup[1];
      }
      
      const isCommentsPage = url.endsWith('/comments');
      
      articleInfoEl.textContent = articleId.substring(0, 16) + '...';
      articleInfoEl.className = 'status-value';
      
      if (isCommentsPage) {
        statusEl.textContent = 'コメントページ';
        statusEl.className = 'status-value success';
      } else {
        statusEl.textContent = '記事ページ';
        statusEl.className = 'status-value';
      }
    });
  }
  
  function showMessage(text, type) {
    messageEl.textContent = text;
    messageEl.className = `message show ${type}`;
  }
  
  function hideMessage() {
    messageEl.className = 'message';
  }
  
  function checkVersion() {
    const versionInfoEl = document.getElementById('versionInfo');
    const updateBanner = document.getElementById('updateBanner');
    const updateText = document.getElementById('updateText');
    const updateLink = document.getElementById('updateLink');
    
    chrome.runtime.sendMessage({ action: 'checkVersion' }, (response) => {
      if (chrome.runtime.lastError || !response) return;
      
      versionInfoEl.textContent = `v${response.currentVersion}`;
      
      if (response.hasUpdate) {
        updateText.textContent = `v${response.latestVersion} に更新可能`;
        updateLink.href = response.releaseUrl;
        updateBanner.style.display = 'flex';
      }
    });
  }
});
