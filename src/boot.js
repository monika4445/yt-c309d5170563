function showBootError(error) {
  const message = error && error.message ? error.message : String(error);
  console.error(error);
  const status = document.getElementById('status');
  const text = document.getElementById('status-text');
  if (!status || !text) {
    return;
  }
  status.classList.add('error');
  status.style.display = 'flex';
  text.textContent = `Սխալ՝ ${message}\nError: ${message}`;
  if (!document.getElementById('status-reload')) {
    const button = document.createElement('button');
    button.id = 'status-reload';
    button.type = 'button';
    button.textContent = 'Կրկին փորձել / Retry';
    button.style.cssText = 'margin-top:14px;min-height:44px;padding:0 18px;border-radius:10px;border:0;background:#ffd84d;color:#1a1a1a;font:600 15px inherit;cursor:pointer';
    button.addEventListener('click', () => {
      try {
        window.location.reload();
      } catch (reloadError) {
        console.error(reloadError);
      }
    });
    text.parentNode.appendChild(button);
  }
}

import('./main.js').catch(showBootError);
