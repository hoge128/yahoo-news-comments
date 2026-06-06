document.addEventListener('DOMContentLoaded', () => {
  const fetchButton = document.getElementById('fetchButton');
  const stopButton = document.getElementById('stopButton');
  const statusEl = document.getElementById('status');
  const articleInfoEl = document.getElementById('articleInfo');
  const messageEl = document.getElementById('message');
  
  checkCurrentTab();
  checkFetchingStatus();
  
  fetchButton.addEventListener('click', () => {
    fetchButton.disabled = true;
    fetchButton.innerHTML = '<span class="loading"></span>取得中...';
    stopButton.style.display = 'block';
    statusEl.textContent = '取得中...';
    statusEl.className = 'status-value';
    hideMessage();
    
    chrome.runtime.sendMessage({ action: 'startFetch' }, (response) => {
      fetchButton.disabled = false;
      fetchButton.innerHTML = 'コメントを取得してダウンロード';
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
        articleInfoEl.textContent = 'タブが見つかりません';
        articleInfoEl.className = 'status-value error';
        fetchButton.disabled = true;
        return;
      }
      
      const url = tabs[0].url;
      
      if (!url || !url.match(/https:\/\/news\.yahoo\.co\.jp\/(articles\/[a-f0-9]+|pickup\/\d+)/)) {
        articleInfoEl.textContent = 'Yahoo!ニュース記事を開いてください';
        articleInfoEl.className = 'status-value error';
        fetchButton.disabled = true;
        return;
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
});
