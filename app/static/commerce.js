(() => {
  "use strict";
  const root = document.querySelector(".commerce");
  if (!root) return;
  const kk = document.documentElement.lang === "kk";
  const t = (ru, kazakh) => kk ? kazakh : ru;
  const toast = root.querySelector(".co-toast");
  const sheet = root.querySelector(".co-sheet");
  const page = sheet.dataset.coPage;
  const slot = (name, parent = sheet) => parent.querySelector(`[data-co-slot="${name}"]`);
  const navigationPage = page === "/menu" || page === "/admin/menu";
  const inlineMenu = root.hasAttribute("data-co-inline");
  const inlineHeading = root.querySelector("#menu-title");
  const inlineLoading = root.querySelector("[data-co-loading]");
  const inlineError = root.querySelector("[data-co-load-error]");
  const pendingActions = new Set();
  const storage = {
    get(key) { try { return sessionStorage.getItem("atelier-" + key); } catch { return null; } },
    set(key, value) { try { sessionStorage.setItem("atelier-" + key, value); } catch { /* Storage may be disabled. */ } },
    remove(key) { try { sessionStorage.removeItem("atelier-" + key); } catch { /* In-memory use still works. */ } }
  };
  let toastTimer = 0;
  function notify(message, error = false, retry) {
    clearTimeout(toastTimer);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", t("Закрыть", "Жабу"));
    close.addEventListener("click", () => { toast.hidden = true; });
    toast.replaceChildren(document.createTextNode(message), close);
    if (retry) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "co-toast-retry";
      button.textContent = t("Повторить", "Қайталау");
      button.addEventListener("click", () => {
        toast.hidden = true;
        retry();
      });
      close.before(button);
    }
    toast.classList.toggle("co-error", error);
    toast.hidden = false;
    if (!error) toastTimer = setTimeout(() => { toast.hidden = true; }, 5500);
  }
  const translatedErrors = {
    "Блюдо не найдено": "Тағам табылмады.",
    "Категория не найдена": "Санат табылмады.",
    "Бронь не найдена": "Бронь табылмады.",
    "Промокод не найден": "Промокод табылмады.",
    "Промокод не действует": "Промокод жарамсыз.",
    "Этот код уже существует": "Мұндай промокод бұрыннан бар.",
    "Корзина пуста": "Себет бос.",
    "Блюдо временно недоступно": "Бұл тағам уақытша қолжетімсіз.",
    "Перенесите или удалите блюда этой категории": "Алдымен осы санаттағы тағамдарды басқа санатқа ауыстырыңыз немесе жойыңыз.",
    "Для этой брони уже оформлен предзаказ": "Бұл броньға тапсырыс беріліп қойған.",
    "Для предзаказа нужна предстоящая подтверждённая бронь": "Алдын ала тапсырыс беру үшін расталған алдағы бронь қажет.",
    "Можно заказать до 99 порций каждого блюда": "Бір тағамнан ең көбі 99 порцияға тапсырыс бере аласыз.",
    "Позиция отсутствует в корзине": "Бұл тағам себетте жоқ.",
    "Последний день акции раньше первого": "Аяқталу күні басталу күнінен ерте болмауы керек.",
    "Ключ подтверждения уже использован для другого заказа": "Бұл растау кілті басқа тапсырыс үшін қолданылған.",
    "Фотография должна быть меньше 5 МБ": "Суреттің көлемі 5 МБ-тан аспауы керек.",
    "Выберите фотографию JPEG, PNG или WebP размером до 4096 × 4096": "Өлшемі 4096 × 4096 пиксельге дейінгі JPEG, PNG немесе WebP суретін таңдаңыз.",
    "Один отзыв на блюдо доступен после завершённого посещения с этим блюдом в предзаказе": "Алдын ала тапсырыспен келген соң, осы тағамға бір пікір қалдыруға болады."
  };
  function errorText(status, detail) {
    if (status === 401) return t("Войдите в кабинет и повторите действие.", "Кабинетке кіріп, әрекетті қайталаңыз.");
    if (typeof detail === "string") {
      if (!kk) return detail;
      if (translatedErrors[detail]) return translatedErrors[detail];
      if (detail.startsWith("Временно недоступно блюдо")) return "Себеттегі бір тағам уақытша жоқ. Оны алып тастап, қайталаңыз.";
    }
    if (status === 403) return t("Доступ закрыт. Проверьте вход в кабинет и обновите страницу.", "Қолжетімсіз. Кабинетке кіргеніңізді тексеріп, бетті жаңартыңыз.");
    if (status === 422) return t("Проверьте значения и заполните обязательные поля.", "Енгізілген мәндерді тексеріп, міндетті жолдарды толтырыңыз.");
    return t("Не удалось сохранить изменения. Попробуйте ещё раз.", "Өзгерістерді сақтау мүмкін болмады. Қайта көріңіз.");
  }
  async function api(path, method, payload) {
    const cookie = document.cookie.split("; ").find(part => part.startsWith("atelier_csrf="));
    const csrf = cookie ? decodeURIComponent(cookie.slice("atelier_csrf=".length)) : document.querySelector('meta[name="csrf-token"]')?.content;
    const headers = {"X-CSRF-Token": csrf || "", Accept: "application/json"};
    let body;
    if (payload instanceof FormData) body = payload;
    else if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(payload);
    }
    let response;
    try {
      response = await fetch(path, {method, headers, body, credentials: "same-origin"});
    } catch {
      throw new Error(t("Нет связи с сервером. Проверьте подключение и повторите действие.", "Сервермен байланыс жоқ. Қосылымды тексеріп, әрекетті қайталаңыз."));
    }
    const result = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) throw new Error(errorText(response.status, result?.detail));
    return result;
  }
  async function perform(control, operation, group = control.closest("form") || control) {
    if (pendingActions.has(group)) return;
    pendingActions.add(group);
    control.setAttribute("aria-disabled", "true");
    control.setAttribute("aria-busy", "true");
    const scope = control.closest("form") || control.parentElement;
    scope.querySelector(".co-action-error")?.remove();
    try {
      await operation();
    } catch (error) {
      const note = document.createElement("p");
      note.className = "co-action-error co-status co-error";
      note.setAttribute("role", "alert");
      note.textContent = error.message;
      if (scope.isConnected) scope.append(note);
      else notify(error.message, true);
    } finally {
      pendingActions.delete(group);
      control.removeAttribute("aria-disabled");
      control.removeAttribute("aria-busy");
      if (group === "admin" && deferredNavigation) {
        const next = deferredNavigation;
        deferredNavigation = null;
        next();
      }
    }
  }

  function animateUpdate(element) {
    element.classList.remove("co-updated");
    requestAnimationFrame(() => element.classList.add("co-updated"));
  }
  function replaceContents(name, fresh) {
    const current = slot(name);
    current.replaceChildren(...slot(name, fresh).childNodes);
    return current;
  }
  async function loadSheet(url, signal) {
    const response = await fetch(url, {
      headers: {"X-Atelier-Fragment": "commerce"}, credentials: "same-origin", signal
    });
    const finalUrl = new URL(response.url);
    finalUrl.hash = url.hash;
    if (finalUrl.pathname !== page) return {url: finalUrl};
    if (!response.ok) throw new Error();
    const markup = document.createElement("template");
    markup.innerHTML = await response.text();
    const fresh = markup.content.querySelector(".co-sheet");
    if (fresh?.dataset.coPage !== page) throw new Error();
    if (page === "/menu" && ["categories", "filter", "results"].some(name => !slot(name, fresh))) throw new Error();
    return {fresh, url: finalUrl};
  }
  function refreshError(retry) {
    notify(t("Изменение сохранено. Не удалось обновить данные на экране.", "Өзгеріс сақталды. Экрандағы деректерді жаңарту мүмкін болмады."), true, retry);
  }
  async function refreshAfterSave(message, update) {
    try {
      const updated = await update();
      if (message && updated !== false) notify(message);
    } catch {
      refreshError(() => refreshAfterSave(message, update));
    }
  }
  function keyFor(element) { return element.id || element.dataset.coPersist; }
  function reconcile(parent, fresh, update) {
    const existing = new Map(Array.from(parent.children, child => [keyFor(child), child]));
    const wanted = Array.from(fresh.children, child => {
      const key = keyFor(child);
      const current = key && existing.get(key);
      if (!current) return child;
      return update(current, child) || current;
    });
    const keep = new Set(wanted);
    for (const child of Array.from(parent.children)) {
      if (!keep.has(child)) child.remove();
    }
    let cursor = parent.firstElementChild;
    for (const child of wanted) {
      if (child === cursor) cursor = cursor.nextElementSibling;
      else parent.insertBefore(child, cursor);
    }
  }
  function snapshotField(field) { return field.type === "checkbox" ? field.checked : field.value; }
  function fieldSnapshot(form) {
    return new Map(Array.from(form.elements)
      .filter(field => field.name && !["hidden", "file"].includes(field.type))
      .map(field => [field.name, snapshotField(field)]));
  }
  function restoreField(field, value) {
    if (field.type === "checkbox") field.checked = value;
    else if (field.tagName !== "SELECT" || Array.from(field.options).some(option => option.value === value)) field.value = value;
  }
  function syncFields(current, fresh, preserve = () => false) {
    for (const [name, value] of fieldSnapshot(fresh)) {
      const field = current.elements.namedItem(name);
      const incoming = fresh.elements.namedItem(name);
      if (!field) continue;
      const before = snapshotField(field);
      const keep = preserve(name, before);
      if (field.type === "checkbox") field.defaultChecked = incoming.defaultChecked;
      else if (field.tagName === "SELECT" && field.innerHTML !== incoming.innerHTML) field.replaceChildren(...incoming.childNodes);
      else if (field.tagName !== "SELECT") field.defaultValue = incoming.defaultValue;
      const next = keep ? before : value;
      if (snapshotField(field) !== next) restoreField(field, next);
    }
  }
  function focusIfLost(active, target) {
    if (document.activeElement !== document.body || active === document.body) return;
    (active?.isConnected ? active : target)?.focus({preventScroll: true});
  }

  const cash = new Intl.NumberFormat("ru-KZ");
  function currency(value) {
    const whole = cash.format(Math.floor(value / 100)).replace(/\u00a0/g, "\u202f");
    const fraction = value % 100;
    return whole + (fraction ? "," + String(fraction).padStart(2, "0") : "") + " ₸";
  }
  const quoteForm = () => root.querySelector('[data-command="quote"]');
  const cartSubtotal = () => Number(root.querySelector("[data-cart-subtotal]")?.dataset.cartSubtotal || 0);
  let applied = "";
  function showTotals(discount, total) {
    root.querySelector("[data-discount]").textContent = currency(discount);
    root.querySelector("[data-total]").textContent = currency(total);
  }
  function updatePromoDraft() {
    const input = quoteForm()?.elements.promo_code;
    if (input?.value) storage.set("cart-promo", JSON.stringify({code: input.value, applied}));
    else storage.remove("cart-promo");
  }
  async function applyCode(form) {
    const code = form.elements.promo_code.value.trim().toUpperCase();
    if (!code) {
      applied = "";
      showTotals(0, cartSubtotal());
      animateUpdate(root.querySelector("[data-cart-subtotal]"));
      updatePromoDraft();
      notify(t("Промокод снят.", "Промокод алынып тасталды."));
      return;
    }
    const quote = await api("/api/cart/quote", "POST", {promo_code: code});
    if (form.elements.promo_code.value.trim().toUpperCase() !== code) return;
    applied = quote.promo_code;
    form.elements.promo_code.value = applied;
    showTotals(quote.discount_tiyn, quote.total_tiyn);
    animateUpdate(root.querySelector("[data-cart-subtotal]"));
    updatePromoDraft();
    notify(t("Промокод применён.", "Промокод қолданылды."));
  }
  root.addEventListener("input", event => {
    if (event.target.name !== "promo_code") return;
    applied = "";
    showTotals(0, cartSubtotal());
    updatePromoDraft();
  });
  root.addEventListener("change", event => {
    if (event.target.name !== "reservation_id") return;
    const url = new URL(location.href);
    if (event.target.value) url.searchParams.set("reservation_id", event.target.value);
    else url.searchParams.delete("reservation_id");
    history.replaceState(history.state, "", url);
  });
  async function restoreQuote(code) {
    try {
      const quote = await api("/api/cart/quote", "POST", {promo_code: code});
      if (applied !== code || quoteForm()?.elements.promo_code.value.trim().toUpperCase() !== code) return;
      showTotals(quote.discount_tiyn, quote.total_tiyn);
    } catch (error) {
      if (applied !== code) return;
      applied = "";
      updatePromoDraft();
      notify(error.message, true);
      return false;
    }
  }
  if (quoteForm()) {
    let promo;
    try { promo = JSON.parse(storage.get("cart-promo") || "null"); } catch { /* Ignore an old draft. */ }
    if (typeof promo?.code === "string" && typeof promo.applied === "string") {
      quoteForm().elements.promo_code.value = promo.code;
      applied = promo.applied;
      if (applied) {
        pendingActions.add("cart");
        restoreQuote(applied).finally(() => pendingActions.delete("cart"));
      }
    }
  } else if (page === "/cart") storage.remove("cart-promo");

  function showEmpty(name) {
    const section = slot(name);
    section.replaceChildren(root.querySelector(`[data-co-empty-${name}]`).content.cloneNode(true));
    animateUpdate(section);
    return section.querySelector("a");
  }
  async function updateCart(cart, submitted) {
    const current = slot("cart");
    const active = document.activeElement;
    const rowWithFocus = active.closest("[data-line-id]");
    const nextFocus = rowWithFocus?.nextElementSibling || rowWithFocus?.previousElementSibling;
    if (!cart.items.length) {
      const link = showEmpty("cart");
      link.dataset.coContinue = "";
      restoreMenuLinks(current);
      if (current.contains(active) || !active.isConnected) focusIfLost(active, link);
      applied = "";
      updatePromoDraft();
      return;
    }
    const list = current.querySelector(".co-cart-products");
    const rows = new Map(Array.from(list.querySelectorAll("[data-line-id]"), row => [Number(row.dataset.lineId), row]));
    if (cart.items.some(item => rows.get(item.dish_id)?.dataset.available !== String(item.dish.available))) {
      const result = await loadSheet(new URL(location.href));
      if (!result.fresh) throw new Error();
      reconcile(list, slot("cart", result.fresh).querySelector(".co-cart-products"), (row, fresh) => {
        if (row.dataset.available === fresh.dataset.available) return row;
        const field = row.querySelector('[name="quantity"]');
        const target = fresh.querySelector('[name="quantity"]');
        if (field.value !== field.defaultValue) target.value = field.value;
        return fresh;
      });
      rows.clear();
      list.querySelectorAll("[data-line-id]").forEach(row => rows.set(Number(row.dataset.lineId), row));
    }
    const remaining = new Set();
    for (const item of cart.items) {
      const row = rows.get(item.dish_id);
      if (!row) continue;
      remaining.add(row);
      const field = row.querySelector('[name="quantity"]');
      const draft = field.value !== field.defaultValue && (submitted?.field !== field || field.value !== submitted?.value);
      field.defaultValue = item.quantity;
      if (!draft) field.value = item.quantity;
      const title = row.querySelector("h2 a");
      title.textContent = t(item.dish.name_ru, item.dish.name_kk);
      row.querySelector("[data-unit-price]").textContent = currency(item.dish.price_tiyn);
      row.querySelector("[data-line-total]").textContent = currency(item.line_total_tiyn);
    }
    for (const row of rows.values()) if (!remaining.has(row)) row.remove();
    const neighbor = nextFocus?.isConnected ? nextFocus.querySelector("[data-remove-item]") : null;
    const fallback = neighbor || list.querySelector("a[data-co-persist]");
    focusIfLost(active, fallback);
    const totals = current.querySelector("[data-cart-subtotal]");
    totals.dataset.cartSubtotal = cart.subtotal_tiyn;
    totals.querySelector("[data-subtotal]").textContent = currency(cart.subtotal_tiyn);
    showTotals(0, cart.subtotal_tiyn);
    const quoted = applied ? await restoreQuote(applied) : true;
    animateUpdate(totals);
    return quoted;
  }
  let pendingOrder = null;
  try { pendingOrder = JSON.parse(storage.get("checkout") || "null"); } catch { /* Start a new attempt. */ }
  function newKey() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,"0")).join("");
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
  }
  async function submitOrder(form) {
    if (quoteForm().elements.promo_code.value.trim().toUpperCase() !== applied) {
      quoteForm().elements.promo_code.focus();
      throw new Error(t("Примените промокод или очистите его поле перед оформлением.", "Тапсырыс берер алдында промокодты қолданыңыз немесе жолды тазалаңыз."));
    }
    const reservation = Number(form.elements.reservation_id.value);
    const signature = JSON.stringify([reservation, applied, cartSubtotal()]);
    if (!pendingOrder || pendingOrder.signature !== signature) {
      pendingOrder = {signature, key: newKey()};
      storage.set("checkout", JSON.stringify(pendingOrder));
    }
    const order = await api("/api/orders", "POST", {reservation_id: reservation, promo_code: applied || null, idempotency_key: pendingOrder.key});
    storage.remove("checkout");
    storage.remove("cart-promo");
    location.assign("/orders?created=" + encodeURIComponent(order.id) + "#order-" + encodeURIComponent(order.id));
  }
  const saved = () => t("Изменения сохранены.", "Өзгерістер сақталды.");
  const menuKey = "commerce-menu-url";
  const menuHash = url => "#menu" + (url?.search || "");
  const isMenuHash = hash => hash === "#menu" || hash.startsWith("#menu?");
  const menuIsOpen = () => !root.hidden && isMenuHash(location.hash);
  const viewUrl = url => inlineMenu ? new URL(menuHash(url), location.href) : url;
  const relativeUrl = url => url.pathname + url.search + url.hash;
  let renderedUrl = inlineMenu ? null : new URL(location.href);
  let navigation;
  let deferredNavigation;
  let scrollTimer;
  function rememberView() {
    if (!renderedUrl || viewUrl(renderedUrl).href !== location.href) return;
    const commerce = {scrollX: window.scrollX, scrollY: window.scrollY, filterOpen: slot("filter")?.open};
    const previous = history.state?.commerce;
    if (previous?.scrollX === commerce.scrollX && previous.scrollY === commerce.scrollY && previous.filterOpen === commerce.filterOpen) return;
    history.replaceState({...history.state, commerce}, "");
  }
  function rememberMenu() {
    storage.set(menuKey, inlineMenu ? relativeUrl(viewUrl(renderedUrl)) : renderedUrl.pathname + renderedUrl.search);
  }
  function lastMenuAddress() {
    const saved = storage.get(menuKey);
    if (!saved) return null;
    try {
      const url = new URL(saved, location.origin);
      if (url.origin === location.origin && (url.pathname === "/menu" || (url.pathname === "/" && isMenuHash(url.hash)))) return url;
    } catch { /* Ignore an invalid saved URL. */ }
    return null;
  }
  function restoreMenuLinks(parent = root) {
    const lastMenu = lastMenuAddress();
    if (!lastMenu || (!isMenuHash(lastMenu.hash) && !lastMenu.search)) return;
    parent.querySelectorAll('[data-co-continue], [data-co-slot="cart"] .co-empty a').forEach(link => { link.href = relativeUrl(lastMenu); });
  }
  function keepInlineReturnAddress(results) {
    const from = relativeUrl(viewUrl(renderedUrl));
    for (const link of results.querySelectorAll(".co-entry a[href]")) {
      const address = new URL(link.href);
      if (!address.searchParams.has("from")) continue;
      address.searchParams.set("from", from);
      link.href = relativeUrl(address);
    }
  }
  function fieldIsDraft(field, value) {
    if (field.type === "checkbox") return value !== field.defaultChecked;
    if (field.tagName === "SELECT") {
      const initial = Array.from(field.options).find(option => option.defaultSelected) || field.options[0];
      return value !== initial?.value;
    }
    return value !== field.defaultValue;
  }
  function syncMenu(fresh, reason, snapshot, state) {
    const filter = slot("filter");
    const incoming = slot("filter", fresh);
    const form = filter.querySelector("form");
    const incomingForm = incoming.querySelector("form");
    const keepDraft = reason !== "reset" && reason !== "history";
    syncFields(form, incomingForm, (name, value) => keepDraft && (reason === "search"
      ? snapshot.get(name) !== value : fieldIsDraft(form.elements.namedItem(name), value)));
    const category = form.elements.namedItem("category_id");
    const nextCategory = incomingForm.elements.namedItem("category_id");
    if (category && nextCategory) category.value = nextCategory.value;
    else if (category) category.remove();
    else if (nextCategory) form.prepend(nextCategory);
    if (reason === "history") filter.open = state?.filterOpen ?? incoming.open;
    else if (reason === "reset") filter.open = incoming.open;
    return replaceContents("results", fresh);
  }
  function syncAdmin(fresh, reason, snapshot, edit) {
    const current = slot("admin");
    const incoming = slot("admin", fresh);
    if (current.dataset.coTab !== incoming.dataset.coTab) {
      current.dataset.coTab = incoming.dataset.coTab;
      current.replaceChildren(...incoming.childNodes);
      return current;
    }
    reconcile(current, incoming, (node, replacement) => {
      if (node.dataset.coPersist === "pagination") {
        node.replaceChildren(...replacement.childNodes);
      } else if (node.dataset.coPersist === "search") {
        syncFields(node, replacement, (name, value) => reason === "mutation" ||
          (reason === "search" ? snapshot.get(name) !== value : reason !== "history" && fieldIsDraft(node.elements.namedItem(name), value)));
      } else if (node.id === edit?.id) {
        node.querySelector("summary").replaceChildren(...replacement.querySelector("summary").childNodes);
        if (edit.form?.matches(".co-admin-form")) {
          syncFields(edit.form, replacement.querySelector(".co-admin-form"), (name, value) => edit.submitted.get(name) !== value);
        }
        const currentPhoto = node.querySelector("[data-co-photo-current]");
        if (currentPhoto) {
          const incomingPhoto = replacement.querySelector("[data-co-photo-current]");
          if (currentPhoto.innerHTML !== incomingPhoto.innerHTML) currentPhoto.replaceChildren(...incomingPhoto.childNodes);
          const submit = node.querySelector('.co-upload [type="submit"]');
          submit.textContent = replacement.querySelector('.co-upload [type="submit"]').textContent;
        }
        const remove = node.querySelector("[data-delete]");
        remove.dataset.object = replacement.querySelector("[data-delete]").dataset.object;
        node.open = true;
      } else if (reason === "history" && replacement.open) {
        node.open = true;
      }
    });
    return current;
  }
  function matchAnchor(container, active) {
    if (!active?.matches("a[href]")) return null;
    return Array.from(container.querySelectorAll("a[href]")).find(anchor => anchor.href === active.href);
  }
  async function navigate(url, reason, state = history.state?.commerce) {
    if (inlineMenu && !menuIsOpen()) return false;
    if (pendingActions.has("admin")) {
      deferredNavigation = () => navigate(url, reason, state);
      return;
    }
    if (reason === "history" && url.pathname === renderedUrl?.pathname && url.search === renderedUrl.search) {
      navigation?.abort();
      renderedUrl = url;
      if (inlineMenu) {
        if (state) {
          slot("filter").open = state.filterOpen;
          window.scrollTo(state.scrollX, state.scrollY);
        }
        rememberMenu();
      }
      return true;
    }
    const opening = inlineMenu && !renderedUrl;
    const current = slot(page === "/menu" ? "results" : "admin") || sheet;
    const form = page === "/menu" ? slot("filter")?.querySelector("form") : current.querySelector(".co-admin-search");
    const snapshot = form ? fieldSnapshot(form) : null;
    const startedAt = location.href;
    navigation?.abort();
    const request = new AbortController();
    navigation = request;
    const obsolete = () => navigation !== request || request.signal.aborted || (inlineMenu && startedAt !== location.href);
    if (opening) {
      inlineError.hidden = true;
      inlineLoading.hidden = false;
    } else current.setAttribute("aria-busy", "true");
    try {
      const result = await loadSheet(url, request.signal);
      if (obsolete()) return false;
      if (!result.fresh) {
        if (inlineMenu) throw new Error();
        location.assign(result.url);
        return;
      }
      const active = document.activeElement;
      const categories = slot("categories");
      const inCategories = categories?.contains(active);
      const inResults = current.contains(active);
      const incomingHeading = opening && result.fresh.querySelector(".co-menu-head h1");
      if (opening && !incomingHeading) throw new Error();
      if (reason !== "history") rememberView();
      const destination = viewUrl(result.url);
      if (destination.href !== location.href) {
        if (reason === "history") history.replaceState(history.state, "", destination);
        else history.pushState(null, "", destination);
      }
      renderedUrl = result.url;
      if (opening) {
        incomingHeading.replaceWith(inlineHeading);
        sheet.replaceChildren(...result.fresh.childNodes);
        if (state) slot("filter").open = state.filterOpen;
      } else {
        replaceContents("categories", result.fresh);
      }
      if (page === "/menu") {
        if (!opening) syncMenu(result.fresh, reason, snapshot, state);
        if (inlineMenu) keepInlineReturnAddress(slot("results"));
        rememberMenu();
        const count = slot("results").querySelector("[data-co-result-count], .co-empty h2");
        root.querySelector("[data-co-announcement]").textContent = count?.textContent || "";
      } else syncAdmin(result.fresh, reason, snapshot);
      if (reason === "history" && state) window.scrollTo(state.scrollX, state.scrollY);
      else if (reason === "paging") current.scrollIntoView({block: "start"});
      if (opening && inResults) focusIfLost(active, inlineHeading);
      else if (inCategories) focusIfLost(active, matchAnchor(categories, active) || categories.querySelector('[aria-current="page"]'));
      else if (inResults) focusIfLost(active, (reason !== "paging" && matchAnchor(current, active)) || current);
      animateUpdate(current);
      rememberView();
      return true;
    } catch {
      if (obsolete()) return false;
      if (opening) {
        inlineError.querySelector("a").href = relativeUrl(url);
        inlineError.hidden = false;
      } else {
        notify(t("Не удалось открыть результаты. Попробуйте ещё раз.", "Нәтижелерді ашу мүмкін болмады. Қайта көріңіз."), true,
          () => navigate(url, reason, state));
      }
      return true;
    } finally {
      if (navigation === request) {
        navigation = null;
        current.removeAttribute("aria-busy");
        if (opening) inlineLoading.hidden = true;
      }
    }
  }
  async function openInlineMenu() {
    const url = new URL("/menu", location.origin);
    url.search = location.hash.slice("#menu".length);
    return (await navigate(url, "history")) ? inlineHeading : null;
  }
  if (inlineMenu) {
    window.atelierInlineMenu = {
      open: openInlineMenu,
      close() {
        navigation?.abort();
        toast.hidden = true;
      },
      href() {
        if (renderedUrl) return menuHash(renderedUrl);
        const saved = lastMenuAddress();
        return saved?.pathname === "/" ? saved.hash : menuHash(saved);
      }
    };
    inlineError.querySelector("[data-co-retry]").addEventListener("click", async event => {
      const control = event.currentTarget;
      const heading = await openInlineMenu();
      if (!heading || (document.activeElement !== document.body && document.activeElement !== control)) return;
      (renderedUrl ? heading : control).focus({preventScroll: true});
    });
    root.addEventListener("toggle", event => {
      if (event.target.matches('[data-co-slot="filter"]')) rememberView();
    }, true);
  }
  if (navigationPage) {
    const initial = history.state?.commerce;
    if (!inlineMenu) {
      if (page === "/menu") rememberMenu();
      if (initial && slot("filter")) slot("filter").open = initial.filterOpen;
      window.addEventListener("popstate", event => navigate(new URL(location.href), "history", event.state?.commerce));
    }
    window.addEventListener("scroll", () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(rememberView, 250);
    }, {passive: true});
    window.addEventListener("pagehide", () => {
      rememberView();
      navigation?.abort();
    });
    window.addEventListener("pageshow", event => {
      if (inlineMenu && event.persisted && menuIsOpen()) openInlineMenu();
      else if (!inlineMenu && initial && !event.persisted) window.scrollTo(initial.scrollX, initial.scrollY);
    });
  }
  if (page === "/cart") restoreMenuLinks();

  async function refreshAdmin(message, edit, removing = false) {
    const source = renderedUrl.href;
    const url = new URL(source);
    if (removing) {
      if (url.searchParams.get("edit") === edit.resourceId) url.searchParams.delete("edit");
      if (url.hash === "#" + edit.id) url.hash = "";
    } else url.searchParams.set("edit", edit.resourceId);
    await refreshAfterSave(message, async () => {
      if (deferredNavigation || source !== renderedUrl.href || location.href !== source) return;
      const result = await loadSheet(url);
      if (deferredNavigation || source !== renderedUrl.href || location.href !== source) return;
      if (!result.fresh) {
        location.assign(result.url);
        return;
      }
      const active = document.activeElement;
      const row = document.getElementById(edit.id);
      const neighbor = row?.nextElementSibling || row?.previousElementSibling;
      const before = row?.contains(active) ? active.getBoundingClientRect().top : null;
      const area = syncAdmin(result.fresh, "mutation", null, removing ? undefined : edit);
      renderedUrl = result.url;
      history.replaceState(history.state, "", renderedUrl);
      const editedRow = document.getElementById(edit.id);
      const photoHeading = active === edit.photoTrigger ? editedRow?.querySelector("[data-co-photo-heading]") : null;
      if (photoHeading) {
        photoHeading.focus({preventScroll: true});
        photoHeading.scrollIntoView({block: "start", behavior: "instant"});
      } else {
        focusIfLost(active, neighbor?.querySelector("summary") || area);
        if (before !== null && document.activeElement === active) window.scrollBy(0, active.getBoundingClientRect().top - before);
      }
      if (!removing) animateUpdate(editedRow || area);
      rememberView();
    });
  }
  function resetSubmitted(form, submitted) {
    const edits = Array.from(fieldSnapshot(form)).filter(([name, value]) => submitted.get(name) !== value);
    form.reset();
    for (const [name, value] of edits) restoreField(form.elements.namedItem(name), value);
  }
  async function adminSubmit(form, fields, type) {
    const id = form.dataset.id;
    const values = Object.fromEntries(fields);
    delete values.csrf;
    if (type === "dish") {
      values.price_tiyn = Math.round(Number(values.price) * 100);
      delete values.price;
      values.category_id = Number(values.category_id);
      values.weight_g = Number(values.weight_g);
      values.available = fields.has("available");
      values.vegetarian = fields.has("vegetarian");
    }
    if (type === "promo") {
      values.code = values.code.trim().toUpperCase();
      values.percent = Number(values.percent);
      values.active = fields.has("active");
      if (values.starts_on > values.ends_on) throw new Error(t("Последний день действия должен быть не раньше первого.", "Аяқталу күні басталу күнінен ерте болмауы керек."));
    }
    const resource = {dish: "dishes", category: "categories", promo: "promos"}[type];
    const submitted = fieldSnapshot(form);
    const photoTrigger = !id && type === "dish" ? document.activeElement : null;
    const row = await api("/api/admin/" + resource + (id ? "/" + id : ""), id ? "PATCH" : "POST", values);
    if (!id) resetSubmitted(form, submitted);
    const message = photoTrigger && !row.image_url
      ? t("Блюдо сохранено. Теперь добавьте фото.", "Тағам сақталды. Енді сурет қосыңыз.") : saved();
    await refreshAdmin(message, {id: type + "-" + row.id, resourceId: String(row.id), form: id ? form : null, submitted, photoTrigger});
  }

  const maxPhotoBytes = 5 * 1024 * 1024;
  async function updatePhotoPreview(input) {
    const preview = input.form.querySelector("[data-co-photo-preview]");
    const image = preview.querySelector("img");
    preview.hidden = true;
    image.removeAttribute("src");
    const file = input.files[0];
    if (!file || file.size > maxPhotoBytes || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) return;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      const side = Math.max(bitmap.width, bitmap.height);
      if (!input.isConnected || input.files[0] !== file || side > 4096) return;
      const scale = Math.min(1, 256 / side);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      image.src = canvas.toDataURL("image/webp");
      preview.hidden = false;
    } catch { /* The server still validates the selected file on submit. */ }
    finally { bitmap?.close(); }
  }
  if (page === "/admin/menu") {
    root.addEventListener("change", event => {
      const input = event.target;
      if (input.matches('.co-upload input[type="file"]')) void updatePhotoPreview(input);
    });
  }

  const handlers = {
    async add(form, fields) {
      await api("/api/cart/items", "POST", {dish_id: Number(fields.get("dish_id")), quantity: 1});
      notify(t("Блюдо добавлено в корзину.", "Тағам себетке қосылды."));
    },
    async review(form, fields) {
      await api("/api/dishes/" + form.dataset.id + "/reviews", "POST", {rating: Number(fields.get("rating")), comment: fields.get("comment").trim()});
      form.dataset.submitted = "true";
      await refreshAfterSave(t("Отзыв опубликован.", "Пікір жарияланды."), async () => {
        const result = await loadSheet(new URL(location.href));
        if (!result.fresh) throw new Error();
        const active = document.activeElement;
        replaceContents("facts", result.fresh);
        const reviews = replaceContents("reviews", result.fresh);
        focusIfLost(active, reviews);
        animateUpdate(reviews.querySelector("li") || reviews);
      });
    },
    async quantity(form, fields) {
      const value = fields.get("quantity");
      const cart = await api("/api/cart/items/" + form.dataset.id, "PATCH", {quantity: Number(value)});
      await refreshAfterSave(t("Количество порций обновлено.", "Порция саны жаңартылды."),
        () => updateCart(cart, {field: form.elements.quantity, value}));
    },
    quote: applyCode,
    checkout: submitOrder,
    "admin-dish": (form, fields) => adminSubmit(form, fields, "dish"),
    "admin-category": (form, fields) => adminSubmit(form, fields, "category"),
    "admin-promo": (form, fields) => adminSubmit(form, fields, "promo"),
    async "admin-photo"(form, fields) {
      const input = form.elements.file;
      const selected = input.files[0];
      const file = fields.get("file");
      if (file.size > maxPhotoBytes) throw new Error(t("Размер фотографии превышает 5 МБ.", "Суреттің көлемі 5 МБ-тан асады."));
      const replacing = Boolean(form.closest(".co-dish-media").querySelector(".co-photo-view"));
      const body = new FormData();
      body.set("file", file);
      await api("/api/admin/dishes/" + form.dataset.id + "/photo", "POST", body);
      if (input.files[0] === selected) {
        input.value = "";
        await updatePhotoPreview(input);
      }
      const message = replacing ? t("Фотография заменена.", "Сурет ауыстырылды.") : t("Фотография загружена.", "Сурет жүктелді.");
      await refreshAdmin(message, {id: "dish-" + form.dataset.id, resourceId: form.dataset.id, form});
    }
  };
  root.addEventListener("submit", event => {
    const form = event.target;
    const handler = handlers[form.dataset.command];
    if (!handler) {
      if (!navigationPage || form.method !== "get" || new URL(form.action).pathname !== page) return;
      event.preventDefault();
      const url = new URL(form.action);
      for (const [name, value] of new FormData(form)) if (value) url.searchParams.set(name, value);
      navigate(url, "search");
      return;
    }
    event.preventDefault();
    if (form.dataset.submitted || (page === "/admin/menu" && navigation)) return;
    const fields = new FormData(form);
    const group = page === "/cart" ? "cart" : page === "/admin/menu" ? "admin" : form;
    perform(event.submitter || form.querySelector('[type="submit"]'), () => handler(form, fields), group);
  });
  root.addEventListener("click", event => {
    const link = event.target.closest("a[href]");
    if (link && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !link.target) {
      const url = new URL(link.href);
      if (link.hasAttribute("data-co-back-menu") && document.referrer && history.length > 1) {
        const source = new URL(document.referrer);
        const query = address => new URLSearchParams(Array.from(address.searchParams).filter(([, value]) => value)).toString();
        if (source.origin === url.origin && source.pathname === url.pathname && query(source) === query(url)) {
          event.preventDefault();
          history.back();
          return;
        }
      }
      if (navigationPage && url.origin === location.origin && url.pathname === page && !link.closest("[data-co-load-error]")) {
        event.preventDefault();
        const reason = link.closest(".co-paging") ? "paging" : link.closest("[data-co-reset]") ? "reset" : "category";
        navigate(url, reason);
        return;
      }
    }
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.favorite) {
      perform(button, async () => {
        const exists = button.getAttribute("aria-pressed") === "true";
        const result = await api("/api/favorites/" + button.dataset.favorite, exists ? "DELETE" : "PUT");
        const row = button.closest(".co-favorite-row");
        if (row && !result.favorite) {
          const active = document.activeElement;
          const neighbor = row.nextElementSibling || row.previousElementSibling;
          row.remove();
          const target = neighbor?.querySelector("[data-favorite]") || showEmpty("favorites");
          focusIfLost(active, target);
        } else {
          button.setAttribute("aria-pressed", String(result.favorite));
          button.textContent = result.favorite ? t("В избранном", "Таңдаулыда") : t("В избранное", "Таңдаулыға қосу");
          animateUpdate(button);
        }
        notify(result.favorite ? t("Блюдо сохранено.", "Тағам сақталды.") : t("Блюдо убрано из избранного.", "Тағам таңдаулыдан алынды."));
      });
    } else if (button.dataset.removeItem) {
      perform(button, async () => {
        const cart = await api("/api/cart/items/" + button.dataset.removeItem, "DELETE");
        await refreshAfterSave(t("Блюдо убрано из корзины.", "Тағам себеттен алынды."), () => updateCart(cart));
      }, "cart");
    } else if (button.dataset.delete) {
      if (navigation || pendingActions.has("admin")) return;
      const name = button.dataset.object;
      if (!window.confirm(t("Удалить «" + name + "»?", "«" + name + "» жойылсын ба?"))) return;
      perform(button, async () => {
        await api(button.dataset.delete, "DELETE");
        const id = button.closest(".co-editor").id;
        await refreshAdmin(t("Запись удалена.", "Жазба жойылды."), {id, resourceId: id.split("-")[1]}, true);
      }, "admin");
    }
  });
})();
