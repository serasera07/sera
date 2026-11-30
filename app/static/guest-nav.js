// Rapid Back or Reload can cancel a native transition before it is ready.
for (const event of ['pageswap', 'pagereveal']) {
  window.addEventListener(event, ({ viewTransition }) => {
    viewTransition?.ready.catch(() => {});
  });
}

// The return address must include the booking zone or receipt fragment.
document.addEventListener('click', event => {
  const language = event.target.closest('a[data-language]');
  if (language) language.search = new URLSearchParams({ next: location.pathname + location.search + location.hash });
});
