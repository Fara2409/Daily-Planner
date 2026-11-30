// Значок с числом на иконке приложения (Badging API).
// iPhone: работает в приложении, установленном на экран «Домой», если разрешены уведомления.
// Android (Chrome/Samsung): точка или число — зависит от оболочки телефона.
// Где не поддерживается — просто ничего не делаем.
export function setBadge(count) {
  try {
    if (!('setAppBadge' in navigator)) return;
    if (count > 0) navigator.setAppBadge(count).catch(() => {});
    else navigator.clearAppBadge().catch(() => {});
  } catch {
    /* не поддерживается */
  }
}
