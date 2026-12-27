(function () {
    'use strict';
    try {
        document.body.classList.toggle('dark-mode', localStorage.getItem('theme') === 'dark');
    } catch (_) {
        // Theme storage is optional; the password form works without JavaScript.
    }
}());

document.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches('.login-form')) return;
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const error = document.getElementById('loginError') || document.createElement('p');
    error.id = 'loginError';
    error.className = 'login-error';
    error.setAttribute('role', 'alert');
    button.before(error);
    try {
        const response = await fetch('/login', {
            method: 'POST', mode: 'same-origin', body: new FormData(form), redirect: 'manual'
        });
        if (response.type === 'opaqueredirect' || response.status === 303) {
            location.replace('/');
            return;
        }
        error.textContent = ({
            401: '비밀번호를 확인해주세요.',
            403: '로그인 시간이 만료되었습니다. 새로고침 후 다시 시도해주세요.',
            429: '요청이 많습니다. 잠시 후 다시 시도해주세요.'
        })[response.status] || '로그인에 실패했습니다. 잠시 후 다시 시도해주세요.';
    } catch {
        error.textContent = '네트워크 연결을 확인해주세요.';
    } finally {
        button.disabled = false;
    }
});
