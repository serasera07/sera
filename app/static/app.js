(() => {
  'use strict';

  const lang = document.documentElement.lang === 'kk' ? 'kk' : 'ru';
  const role = document.documentElement.dataset.role;
  const tr = window.bookingTranslate;
  let serverOffset = 0;
  let restaurantOffset = null;
  const TABLES = window.floorPlanTables;
  const SLOT_TIMES = ['17:00', '17:30', '18:00', '18:30', '19:00', '19:30', '20:00', '20:30'];
  const DEFAULT_TIME = '19:00';
  const BOOKING_MINUTES = 90;
  const ZONE_NAMES = { main: tr('Основной зал'), terrace: tr('Терраса') };
  const STORAGE_KEY = 'restaurant-prototype-reservations-v1';
  const DRAFT_KEY = 'atelier-guest-visit';
  const clockFormat = new Intl.DateTimeFormat('en-GB', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZone: document.documentElement.dataset.restaurantZone || 'Asia/Almaty',
  });
  syncRestaurantClock(document.documentElement.dataset.restaurantTime);
  const initialClock = restaurantClock();
  const defaultDate = slotIsFuture(initialClock.date, DEFAULT_TIME, initialClock)
    ? initialClock.date : shiftDate(initialClock.date, 1);
  const shortDate = new Intl.DateTimeFormat(lang === 'kk' ? 'kk-KZ' : 'ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const dateWithDay = new Intl.DateTimeFormat(lang === 'kk' ? 'kk-KZ' : 'ru-RU', {
    weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC',
  });
  const defaultGuest = { date: defaultDate, time: DEFAULT_TIME, count: 2, tableId: '04', zone: 'main', chosen: false };
  const initialDraft = readGuestDraft();
  const guest = { ...defaultGuest, ...initialDraft?.visit };
  const admin = { date: defaultDate, time: DEFAULT_TIME, tableId: null, zone: 'main' };
  const nodes = {
    homeView: document.querySelector('#home-view'),
    menuView: document.querySelector('#menu-view'),
    guestView: document.querySelector('#guest-view'),
    adminView: document.querySelector('#admin-view'),
    hero: document.querySelector('#restaurant-hero'),
    restaurantHeader: document.querySelector('#restaurant-header'),
    switcher: document.querySelector('.restaurant-switcher-local'),
    staffHeader: document.querySelector('#staff-header'),
    quickBooking: document.querySelector('#quick-booking'),
    guestForm: document.querySelector('#guest-form'),
    guestSummary: document.querySelector('#guest-summary'),
    guestFloor: document.querySelector('#guest-floor'),
    mobileBar: document.querySelector('#mobile-selection'),
    adminFloor: document.querySelector('#admin-floor'),
    adminControls: document.querySelector('#admin-controls'),
    adminList: document.querySelector('#admin-list'),
    dialog: document.querySelector('#booking-dialog'),
    dialogContent: document.querySelector('#dialog-content'),
    announcer: document.querySelector('#booking-announcer'),
  };
  const quickFields = nodes.quickBooking?.elements;
  const quickNotice = document.querySelector('#quick-booking-notice');

  let activeView = null;
  let lastDialogTrigger = null;
  let bookingFromAdmin = false;
  let pendingSave = false;
  let contactVisit = null;
  let contactDraft = null;
  let guestClockTimer;
  let showAllTimes = initialDraft?.showAllTimes ?? false;
  let rememberGuestVisit = Boolean(initialDraft);
  const mobileLayout = window.matchMedia('(max-width: 850px)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const submitVisibility = new IntersectionObserver(syncMobileBar, { threshold: [0, 1] });

  function syncRestaurantClock(value) {
    const instant = Date.parse(value);
    if (!Number.isFinite(instant)) return;
    serverOffset = instant - Date.now();
    const offset = /([+-])(\d{2}):(\d{2})$/.exec(value);
    restaurantOffset = offset ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) : null;
  }

  function restaurantClock() {
    if (restaurantOffset !== null) {
      const local = new Date(Date.now() + serverOffset + restaurantOffset * 60000).toISOString();
      return { date: local.slice(0, 10), time: local.slice(11, 16) };
    }
    const values = Object.fromEntries(clockFormat.formatToParts(new Date(Date.now() + serverOffset)).map(({ type, value }) => [type, value]));
    return {
      date: [values.year, values.month, values.day].join('-'),
      time: [values.hour, values.minute].join(':'),
    };
  }

  function slotIsFuture(date, time, clock) {
    return date > clock.date || (date === clock.date && time > clock.time);
  }

  function firstBookableDate(clock) {
    return SLOT_TIMES.some(time => slotIsFuture(clock.date, time, clock)) ? clock.date : shiftDate(clock.date, 1);
  }

  function nextBookableVisit(date, time, clock) {
    if (slotIsFuture(date, time, clock)) return { date, time };
    const minimum = firstBookableDate(clock);
    const nextDate = date < minimum ? minimum : date;
    return { date: nextDate, time: SLOT_TIMES.find(slot => slotIsFuture(nextDate, slot, clock)) };
  }

  function shiftDate(value, days) {
    const date = new Date(value + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function dateLabel(date, formatter = shortDate) {
    const day = new Date(date + 'T12:00:00Z');
    if (lang === 'kk') {
      const dateText = day.getUTCDate() + ' ' + months[day.getUTCMonth()];
      const weekdays = ['жексенбі', 'дүйсенбі', 'сейсенбі', 'сәрсенбі', 'бейсенбі', 'жұма', 'сенбі'];
      return formatter === dateWithDay ? weekdays[day.getUTCDay()] + ', ' + dateText : dateText;
    }
    return formatter.format(day);
  }

  function validDate(date) {
    return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
  }

  function readGuestDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY));
      const visit = draft?.visit;
      if (!visit || !validDate(visit.date) || !SLOT_TIMES.includes(visit.time) || !Object.hasOwn(ZONE_NAMES, visit.zone) ||
        !Number.isInteger(visit.count) || visit.count < 1 || visit.count > 8) return null;
      const { date, time, count, zone } = visit;
      const table = byTableId(visit.tableId);
      const tableId = table?.zone === zone && table.capacity >= count ? table.id : null;
      return { visit: { date, time, count, zone, tableId, chosen: tableId !== null && visit.chosen === true },
        showAllTimes: draft.showAllTimes === true };
    } catch { return null; }
  }

  function saveGuestDraft() {
    if (!rememberGuestVisit || bookingFromAdmin) return;
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ visit: guest, showAllTimes })); } catch { /* Storage may be disabled. */ }
  }

  function updateGuestVisit(changes) {
    Object.assign(guest, changes);
    if (!bookingFromAdmin) {
      rememberGuestVisit = true;
      saveGuestDraft();
    }
    return renderGuest();
  }

  function clearGuestDraft() {
    rememberGuestVisit = false;
    try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* Storage may be disabled. */ }
  }

  function restoreGuestDraft(reset = false) {
    if (bookingFromAdmin) return;
    const draft = readGuestDraft();
    if (!draft && !rememberGuestVisit && !reset) return;
    const visit = draft?.visit || defaultGuest;
    Object.assign(guest, visit);
    const zone = /^#booking\/(main|terrace)$/.exec(location.hash)?.[1];
    if (zone && zone !== visit.zone) Object.assign(guest, { zone, tableId: null, chosen: false });
    showAllTimes = draft?.showAllTimes ?? false;
    rememberGuestVisit = Boolean(draft);
  }

  function paintQuickBookingTimes(date, time, clock) {
    quickFields.date.min = firstBookableDate(clock);
    for (const option of quickFields.time.options) option.disabled = !slotIsFuture(date, option.value, clock);
    quickFields.time.value = time;
  }

  function paintQuickBooking() {
    if (!quickFields) return;
    const clock = restaurantClock();
    const { date, time } = nextBookableVisit(guest.date, guest.time, clock);
    quickFields.date.value = date;
    quickFields.guests.value = guest.count;
    paintQuickBookingTimes(date, time, clock);
  }

  function saveQuickBookingVisit(date, time) {
    const count = Number(quickFields.guests.value);
    Object.assign(guest, { date, time, count });
    if (byTableId(guest.tableId)?.capacity < count) Object.assign(guest, { tableId: null, chosen: false });
    rememberGuestVisit = true;
    saveGuestDraft();
  }

  function minutes(time) {
    const [hours, mins] = time.split(':').map(Number);
    return hours * 60 + mins;
  }

  function timeRange(time) {
    const end = minutes(time) + BOOKING_MINUTES;
    const endLabel = [Math.floor(end / 60), end % 60].map(part => String(part).padStart(2, '0')).join(':');
    return time + '–' + endLabel;
  }

  function people(count) {
    if (lang === 'kk') return count + ' қонақ';
    if (count === 1) return '1 гость';
    return count + (count < 5 ? ' гостя' : ' гостей');
  }

  function byTableId(id) {
    return TABLES.find(table => table.id === id);
  }

  function safe(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  function glyph(name, className) {
    return typeof window.icon === 'function' ? window.icon(name, className) : '';
  }

  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('atelier-reservations') : null;
  const initialCalendar = document.getElementById('initial-calendar');
  const months = initialCalendar.dataset.months.split(',');
  let calendar = JSON.parse(initialCalendar.textContent);
  let calendarKey = calendarQuery({ ...defaultGuest, date: initialCalendar.dataset.day });
  let pendingCalendar = null;
  let calendarError = null;
  let journal = [];
  let journalDate = '';
  let journalRequest = 0;
  let detailsRecord = null;
  let detailEndpoint = '';
  let displayedReceipt = null;
  let legacyContact = null;

  function apiMessage(error) {
    return tr(error instanceof TypeError ? 'Не удалось связаться с сервером. Попробуйте ещё раз.' : error.message || 'Не удалось связаться с сервером. Попробуйте ещё раз.');
  }

  async function api(url, method = 'GET', body, signal) {
    const headers = { Accept: 'application/json' };
    if (method !== 'GET') {
      headers['X-CSRF-Token'] = decodeURIComponent(document.cookie.match(/(?:^|;\s*)atelier_csrf=([^;]+)/)?.[1] || '');
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(url, { method, headers, signal, cache: 'no-store', body: body ? JSON.stringify(body) : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = typeof data.detail === 'string' ? data.detail : data.detail?.message || 'Проверьте введённые данные.';
      const error = new Error(message);
      error.status = response.status;
      error.alternatives = data.detail?.alternatives;
      throw error;
    }
    return data;
  }

  function toView(record) {
    return { ...record, tableId: record.table_id, count: record.guests };
  }

  function reservationsFor(date) {
    return journal.filter(record => record.date === date);
  }

  function overlaps(record, tableId, time) {
    return ['confirmed', 'arrived'].includes(record.status) && record.tableId === tableId
      && Math.abs(minutes(record.time) - minutes(time)) < BOOKING_MINUTES;
  }

  function conflictingReservation(records, tableId, time) {
    return records.find(record => overlaps(record, tableId, time));
  }

  function guestStatus(table) {
    return calendar?.statuses[table.id] || 'unavailable';
  }

  function selectedGuestTable() {
    const table = byTableId(guest.tableId);
    return table?.zone === guest.zone && guestStatus(table) === 'available' ? table : null;
  }

  function availableTable(zone) {
    return TABLES.filter(t => t.zone === zone && guestStatus(t) === 'available')
      .sort((a, b) => a.capacity - b.capacity || a.id.localeCompare(b.id))[0];
  }

  function calendarQuery({ date, time, count, zone } = guest) {
    return new URLSearchParams({ date, time, guests: count, zone }).toString();
  }

  function renderGuest(force = false) {
    const visit = nextBookableVisit(guest.date, guest.time, restaurantClock());
    if (visit.date !== guest.date || visit.time !== guest.time) guest.chosen = false;
    Object.assign(guest, visit);
    const key = calendarQuery();
    if (pendingCalendar?.key === key) {
      paintGuest();
      return pendingCalendar.promise;
    }
    pendingCalendar?.controller.abort();
    pendingCalendar = null;
    if (!force && key === calendarKey) {
      if (calendarError?.key !== key) calendarError = null;
      paintGuest();
      return Promise.resolve(true);
    }
    if (calendarError?.key !== key) calendarError = null;
    const request = { key, controller: new AbortController() };
    pendingCalendar = request;
    paintGuest();
    request.promise = refreshGuestCalendar(request);
    return request.promise;
  }

  async function refreshGuestCalendar(request) {
    const { key, controller } = request;
    let data;
    try {
      data = await api('/api/availability?' + key, 'GET', undefined, controller.signal);
    } catch (error) {
      if (pendingCalendar !== request) return false;
      pendingCalendar = null;
      calendarError = { key, message: apiMessage(error) };
      if (activeView === 'guest') paintGuest();
      return false;
    }
    if (pendingCalendar !== request || key !== calendarQuery()) return false;
    pendingCalendar = null;
    calendarError = null;
    calendar = data;
    calendarKey = key;
    syncRestaurantClock(data.now);
    if (activeView !== 'guest') return true;
    if (!slotIsFuture(guest.date, guest.time, restaurantClock())) return renderGuest();
    const explicitPick = guest.chosen ? guest.tableId : null;
    paintGuest();
    if (explicitPick && !guest.chosen && !nodes.dialog.open) announce(tr('Этот вариант уже недоступен. Список свободных мест обновлён.'));
    return true;
  }

  function alternativeVisits() {
    return (calendar?.alternatives || []).map(r => ({ date: r.date, time: r.time, table: byTableId(r.table_id) }));
  }

  async function renderAdmin(force = false) {
    if (role !== 'admin' || activeView !== 'admin') return;
    if (!force && journalDate === admin.date) { paintAdmin(); return; }
    const version = ++journalRequest;
    const day = admin.date;
    nodes.adminView.setAttribute('aria-busy', 'true');
    try {
      const rows = await api('/api/admin/reservations?date=' + day);
      if (version !== journalRequest || day !== admin.date || activeView !== 'admin') return;
      journal = rows.map(toView);
      journalDate = day;
      paintAdmin();
    } catch (error) {
      if (version !== journalRequest) return;
      journalDate = '';
      journal = [];
      nodes.adminFloor.replaceChildren();
      nodes.adminList.innerHTML = '<p role="alert">' + safe(apiMessage(error)) + '</p><button class="secondary-button" data-action="reload">' + tr('Повторить') + '</button>';
    } finally {
      if (version === journalRequest) nodes.adminView.removeAttribute('aria-busy');
    }
  }

  function invalidate(afterWrite = false) {
    journalDate = '';
    if (activeView === 'home' && !nodes.quickBooking?.contains(document.activeElement)) paintQuickBooking();
    if (activeView === 'guest') {
      if (afterWrite && pendingCalendar) {
        pendingCalendar.controller.abort();
        pendingCalendar = null;
      }
      renderGuest(true);
    }
    if (activeView === 'admin') renderAdmin(true);
  }

  function changed() {
    channel?.postMessage('updated');
    invalidate(true);
  }

  function legacyRows() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      return (Array.isArray(saved?.records) ? saved.records : []).filter(row =>
        row.guestReceipt === true && typeof row.id === 'string' && validDate(row.date) && SLOT_TIMES.includes(row.time)
        && slotIsFuture(row.date, row.time, restaurantClock()) && Number.isInteger(row.count) && row.count > 0
        && byTableId(row.tableId)?.capacity >= row.count && typeof row.name === 'string' && typeof row.phone === 'string');
    } catch { return []; }
  }


  function alternativesMarkup() {
    const visits = alternativeVisits();
    if (!visits.length) return '<p class="form-hint">' + tr('На ближайшую неделю свободных мест для вашей компании нет.') + '</p>' +
      '<button class="secondary-button button-wide" type="button" data-action="change-date">' + tr('Выбрать другую дату') + '</button>';
    const day = visits[0].date;
    const title = day === guest.date ? tr('Свободные варианты на этот вечер') : tr('Ближайший свободный день') + ' · ' + dateLabel(day);
    return '<div class="booking-alternatives"><p>' + title + '</p>' + visits.map(({ date, time, table }) =>
      '<button type="button" class="secondary-button time-alternative" data-visit-date="' + date +
      '" data-visit-time="' + time + '" data-visit-table="' + table.id + '" data-focus="option-' + date + '-' + time + '-' + table.id + '">' +
      '<strong class="alternative-time">' + (date === guest.date ? '' : dateLabel(date) + ' · ') + timeRange(time) + '</strong> <span>' + ZONE_NAMES[table.zone] +
      ' · ' + tr('столик') + ' ' + table.id + ' · ' + tr(table.location) + '</span></button>').join('') + '</div>';
  }

  function syncMobileBar() {
    const bar = nodes.mobileBar;
    if (!bar) return;
    const submit = nodes.guestSummary.querySelector('[data-action="book"]');
    const bounds = submit?.getBoundingClientRect();
    const submitInView = bounds && bounds.top >= 0 && bounds.bottom <= window.innerHeight;
    const barFocused = bar.contains(document.activeElement);
    bar.hidden = activeView !== 'guest' || nodes.dialog.open || !mobileLayout.matches || !guest.chosen ||
      !submit || submit.disabled || submitInView;
    if (bar.hidden && barFocused && submitInView && !nodes.dialog.open && activeView === 'guest') {
      submit.focus({ preventScroll: true });
    }
  }

  function placeGuestSummary() {
    const floorCard = nodes.guestFloor.closest('.floor-card');
    if (mobileLayout.matches && !guest.tableId) {
      if (nodes.guestSummary.nextElementSibling !== floorCard) floorCard.before(nodes.guestSummary);
    } else if (floorCard.nextElementSibling !== nodes.guestSummary) floorCard.after(nodes.guestSummary);
  }

  function keepTableAboveBar(tableId) {
    requestAnimationFrame(() => {
      if (activeView !== 'guest' || nodes.dialog.open || !nodes.mobileBar || nodes.mobileBar.hidden) return;
      const table = nodes.guestFloor.querySelector('[data-table-id="' + CSS.escape(tableId) + '"]');
      if (!table) return;
      const bounds = table.getBoundingClientRect();
      const overlap = bounds.bottom + 8 - nodes.mobileBar.getBoundingClientRect().top;
      if (overlap > 0 && bounds.top < window.innerHeight && bounds.bottom > 0) {
        window.scrollBy({ top: Math.ceil(overlap), behavior: 'instant' });
      }
    });
  }

  const renderedMarkup = new WeakMap();

  function replaceMarkup(node, markup) {
    if (renderedMarkup.get(node) === markup) return;
    const focused = document.activeElement;
    const key = node.contains(focused) ? focused.getAttribute('data-focus') : null;
    node.innerHTML = markup;
    renderedMarkup.set(node, markup);
    if (key) node.querySelector('[data-focus="' + CSS.escape(key) + '"]:not(:disabled)')?.focus({ preventScroll: true });
  }

  function preserveFloorFocus(element, render) {
    const focused = document.activeElement;
    const tableId = element.contains(focused) ? focused.dataset.tableId : null;
    render();
    if (tableId && (!focused.isConnected || focused.disabled)) {
      const next = element.querySelector('[data-table-id="' + CSS.escape(tableId) + '"]:not(:disabled), [aria-pressed="true"]:not(:disabled)') ||
        element.closest('.floor-card')?.querySelector('[data-zone][aria-pressed="true"]');
      next?.focus({ preventScroll: true });
    }
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function setAttribute(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  function animateBookingEntry(element, distance, opacity = 0) {
    if (reducedMotion.matches || !element.animate) return;
    element.getAnimations().forEach(animation => animation.cancel());
    const styles = getComputedStyle(element);
    element.animate([{ opacity, translate: '0 ' + distance + 'px' }, { opacity: 1, translate: '0 0' }], {
      duration: parseFloat(styles.getPropertyValue('--motion-panel')) || 360,
      easing: styles.getPropertyValue('--motion-ease').trim() || 'ease-out',
    });
  }

  function updateZones(view, zone) {
    view.querySelectorAll('button[data-zone]').forEach(button => {
      const selected = button.dataset.zone === zone;
      button.classList.toggle('is-active', selected);
      setAttribute(button, 'aria-pressed', String(selected));
    });
  }

  function buildGuestControls() {
    nodes.guestForm.innerHTML =
      '<div class="booking-fields">' +
        '<label class="booking-field"><span class="field-label" id="guest-date-label">' + tr('Дата') + '</span>' +
          '<span class="input-with-icon booking-date-control">' + glyph('calendar') +
          '<span class="booking-date-value" aria-hidden="true"></span>' +
          '<input type="date" data-focus="guest-date" id="guest-date" aria-labelledby="guest-date-label"' +
          ' required></span>' +
        '</label>' +
        '<label class="booking-field"><span class="field-label" id="guest-count-label">' + tr('Гости') + '</span>' +
          '<span class="input-with-icon booking-party-control"><select id="guest-count" data-focus="guest-count" aria-labelledby="guest-count-label">' +
          Array.from({length: 8}, (_, index) => index + 1).map(count => '<option value="' + count + '"' +
            '>' + people(count) + '</option>').join('') +
          '</select></span></label>' +
      '</div>' +
      '<div class="booking-time"><div class="booking-time-heading"><p class="field-label" id="booking-time-label">' + tr('Время') + '</p>' +
        '<button type="button" class="time-disclosure" data-action="toggle-times" data-focus="toggle-times" aria-controls="guest-slots"></button></div>' +
      '<div class="slot-grid" id="guest-slots" role="group" aria-labelledby="booking-time-label">' +
        SLOT_TIMES.map(time => '<button type="button" class="slot-button" data-time="' + time + '">' + time + '</button>').join('') +
      '</div></div>';
    nodes.guestSummary.innerHTML =
      '<div class="booking-summary">' +
        '<div class="summary-copy"><strong tabindex="-1" id="selection-title"></strong><span class="summary-meta"></span></div>' +
      '</div>' +
      '<div class="booking-summary-extras" data-guest-alternatives></div>' +
      '<button type="button" class="primary-button booking-submit button-wide" data-action="book">' +
        tr('Продолжить') + ' ' + glyph('arrow-right') + '</button>' +
      '<p class="form-hint">' + glyph('clock') + ' ' + tr('Время за столом — 1 час 30 минут.') + '</p>' +
      '<div class="booking-availability-error" hidden><p class="form-error" role="alert"></p>' +
        '<button type="button" class="secondary-button" data-action="reload">' + tr('Повторить') + '</button></div>' +
      '<div class="booking-summary-extras" data-guest-legacy></div>';
    submitVisibility.observe(nodes.guestSummary.querySelector('[data-action="book"]'));
  }

  function paintGuestControls(clock) {
    const date = nodes.guestForm.querySelector('#guest-date');
    if (date.defaultValue !== guest.date) {
      date.defaultValue = guest.date;
      date.value = guest.date;
    }
    setAttribute(date, 'min', firstBookableDate(clock));
    setText(nodes.guestForm.querySelector('.booking-date-value'), dateLabel(guest.date));
    const count = nodes.guestForm.querySelector('#guest-count');
    if (Number(count.value) !== guest.count) count.value = guest.count;
    const disclosure = nodes.guestForm.querySelector('[data-action="toggle-times"]');
    setAttribute(disclosure, 'aria-expanded', String(showAllTimes));
    setText(disclosure, tr(showAllTimes ? 'Свернуть' : 'Все часы'));

    // Keep the main dinner hours together and retain the selected time in the short list.
    const firstSlot = guest.time < '18:00' ? 0 : guest.time > '19:30' ? 4 : 2;
    const focused = document.activeElement;
    nodes.guestForm.querySelectorAll('.slot-button').forEach((button, index) => {
      const time = button.dataset.time;
      const selected = time === guest.time;
      const disabled = !slotIsFuture(guest.date, time, clock);
      button.classList.toggle('is-active', selected);
      setAttribute(button, 'aria-pressed', String(selected));
      button.hidden = !showAllTimes && (index < firstSlot || index >= firstSlot + 4);
      button.disabled = disabled;
      if (disabled) setAttribute(button, 'title', tr('Это время уже прошло'));
      else button.removeAttribute('title');
    });
    if (focused.matches('.slot-button') && (focused.hidden || focused.disabled)) {
      nodes.guestForm.querySelector('.slot-button.is-active').focus({ preventScroll: true });
    }
  }

  function selectGuestTable(seat) {
    if (calendarKey !== calendarQuery()) return;
    if (!slotIsFuture(guest.date, guest.time, restaurantClock()) || guestStatus(seat) !== 'available') {
      renderGuest();
      announce(tr('Этот вариант уже недоступен. Проверьте свободные столики.'));
      return;
    }
    updateGuestVisit({ tableId: seat.id, chosen: true });
    keepTableAboveBar(seat.id);
    announce(tr('Выбран столик') + ' ' + seat.id + '. ' + tr(seat.location) + '.');
  }

  function paintGuestSummary(table, ready) {
    const summary = nodes.guestSummary;
    const title = summary.querySelector('#selection-title');
    const submit = summary.querySelector('[data-action="book"]');
    const focused = document.activeElement;
    const partyFits = TABLES.some(seat => seat.zone === guest.zone && seat.capacity >= guest.count);
    const emptyMessage = partyFits ? tr('На это время подходящие столики заняты.') : tr('На террасе нет столика для вашей компании.');
    setText(title, table ? tr('Столик') + ' ' + table.id
      : tr(ready ? 'Нет подходящего стола' : calendarError ? 'Не удалось проверить столики' : 'Проверяем доступность столиков'));
    setText(summary.querySelector('.summary-meta'), table ? tr(table.location) + ' · ' + people(guest.count) : ready ? emptyMessage : '');
    summary.querySelector('.booking-summary').classList.toggle('is-empty', ready && !table);
    submit.disabled = ready && !table;
    if (!ready) setAttribute(submit, 'aria-disabled', 'true');
    else submit.removeAttribute('aria-disabled');
    if (submit.disabled && focused === submit) title.focus({ preventScroll: true });

    const alternatives = summary.querySelector('[data-guest-alternatives]');
    const retryBox = summary.querySelector('.booking-availability-error');
    const retry = retryBox.querySelector('button');
    if (ready || calendarError) replaceMarkup(alternatives, ready && !table ? alternativesMarkup() : '');
    if (calendarError) {
      setText(retryBox.querySelector('.form-error'), calendarError.message);
      retryBox.hidden = false;
      setAttribute(retry, 'aria-disabled', String(Boolean(pendingCalendar)));
    } else if (!pendingCalendar) {
      retryBox.hidden = true;
    }
    if ((!focused.isConnected && focused.hasAttribute('data-visit-table')) || (focused === retry && retryBox.hidden)) {
      (submit.disabled ? title : submit).focus({ preventScroll: true });
    }
    replaceMarkup(summary.querySelector('[data-guest-legacy]'), legacyReceipts());
  }

  function paintGuest() {
    const clock = restaurantClock();
    const ready = calendarKey === calendarQuery();
    let table = ready ? selectedGuestTable() : byTableId(guest.tableId);
    if (ready && !table) {
      table = availableTable(guest.zone);
      guest.tableId = table?.id ?? null;
      guest.chosen = false;
    }
    if (!nodes.guestForm.querySelector('#guest-date')) buildGuestControls();
    paintGuestControls(clock);
    updateZones(nodes.guestView, guest.zone);
    const hasSmallTables = TABLES.some(seat => seat.zone === guest.zone && guestStatus(seat) === 'unavailable');
    nodes.guestView.querySelector('[data-capacity-legend]').hidden = !hasSmallTables;
    const selectedLegend = nodes.guestView.querySelector('.status-dot-selected').parentElement;
    setText(selectedLegend.lastChild, tr(table && !guest.chosen ? 'Предложен' : 'Выбран'));
    if (!ready && pendingCalendar) setAttribute(nodes.guestFloor, 'aria-busy', 'true');
    else nodes.guestFloor.removeAttribute('aria-busy');
    const previousFloor = nodes.guestFloor.firstElementChild;
    preserveFloorFocus(nodes.guestFloor, () => window.renderFloorPlan(nodes.guestFloor, {
      zone: guest.zone, selectedId: table?.id, getStatus: guestStatus, onSelect: selectGuestTable,
    }));
    const currentFloor = nodes.guestFloor.firstElementChild;
    if (previousFloor !== currentFloor) animateBookingEntry(currentFloor, 4, .55);
    paintGuestSummary(table, ready);
    if (table) {
      setText(nodes.mobileBar.querySelector('[data-mobile-table]'), tr('Стол') + ' ' + table.id);
      setText(nodes.mobileBar.querySelector('[data-mobile-party]'), people(guest.count) + ' · ' + guest.time);
    }
    if (ready) {
      placeGuestSummary();
      saveGuestDraft();
    }
    syncMobileBar();
    clearTimeout(guestClockTimer);
    if (activeView === 'guest') {
      const nextSlot = SLOT_TIMES.find(time => time > clock.time);
      const cutoffMinutes = nextSlot ? minutes(nextSlot) : 24 * 60;
      const delay = (cutoffMinutes - minutes(clock.time)) * 60000 - (Date.now() + serverOffset) % 60000;
      guestClockTimer = setTimeout(() => renderGuest(), delay + 50);
    }
  }



  function paintAdmin() {
    const records = reservationsFor(admin.date);
    const tables = TABLES.filter(table => table.zone === admin.zone);
    const occupied = tables.filter(table => conflictingReservation(records, table.id, admin.time)).length;
    const list = records.filter(record => byTableId(record.tableId).zone === admin.zone);
    const selectedTable = byTableId(admin.tableId);
    const search = journalFilters.elements.q.value.trim().toLocaleLowerCase();
    const state = journalFilters.elements.status.value;
    const visibleRecords = list.filter(r => (!selectedTable || r.tableId === selectedTable.id) && (!state || r.status === state)
      && [r.name, r.phone, r.id, r.tableId].some(v => String(v).toLocaleLowerCase().includes(search)));
    const intersectingVisits = selectedTable
      ? visibleRecords.filter(record => overlaps(record, selectedTable.id, admin.time)).map(record => timeRange(record.time)) : [];
    updateZones(nodes.adminView, admin.zone);
    preserveFloorFocus(nodes.adminFloor, () => window.renderFloorPlan(nodes.adminFloor, {
      zone: admin.zone,
      selectedId: admin.tableId,
      getStatus: table => (conflictingReservation(records, table.id, admin.time) ? 'reserved' : 'available'),
      selectReserved: true,
      onSelect: table => {
        admin.tableId = admin.tableId === table.id ? null : table.id;
        renderAdmin();
        if (admin.tableId) announce(tr('Показаны брони столика') + ' ' + table.id + '.');
      },
    }));

    replaceMarkup(nodes.adminControls,
      '<div class="admin-filterbar">' +
        '<div class="admin-day-control"><button type="button" class="stepper-button" data-day="-1" data-focus="day-prev" aria-label="' + tr('Предыдущая дата') + '">' +
        glyph('chevron-left') + '</button>' +
        '<label class="input-with-icon">' + glyph('calendar') + '<input type="date" id="admin-date" aria-label="' + tr('Дата бронирований') + '" data-focus="admin-date"' +
        ' value="' + admin.date + '" required></label>' +
        '<button type="button" class="stepper-button" data-day="1" data-focus="day-next" aria-label="' + tr('Следующая дата') + '">' +
        glyph('chevron-right') + '</button></div>' +
        '<label class="admin-time-control">' + glyph('clock') +
        '<select id="admin-time" data-focus="admin-time" aria-label="' + tr('Время для схемы зала') + '">' +
        SLOT_TIMES.map(time => '<option value="' + time + '"' + (time === admin.time ? ' selected' : '') + '>' + time + '</option>').join('') +
        '</select></label>' +
      '</div>');

    let listMarkup = '<p class="admin-empty">' +
      (selectedTable ? tr('У этого столика пока нет броней.') : tr('На эту дату пока нет броней в выбранном зале.')) + '</p>';
    if ((search || state) && !visibleRecords.length) listMarkup = '<p class="admin-empty">' + tr('Поиск не дал результатов.') + '</p>';
    if (visibleRecords.length) {
      listMarkup = '<ul class="reservation-list">' + visibleRecords.map(record =>
        '<li><button type="button" class="reservation-row" data-reservation="' + safe(record.id) + '" data-focus="' + safe(record.id) + '">' +
          '<span class="reservation-time">' + record.time + '</span>' +
          '<span class="reservation-info"><strong>' + safe(record.name) + '</strong>' +
          '<span class="reservation-detail">' + tr('Столик') + ' ' + record.tableId + ' · ' + people(record.count) + '</span></span>' +
          '<span class="reservation-status">' + tr(statusNames[record.status]) + ' ' + glyph('chevron-right') + '</span>' +
        '</button></li>').join('') + '</ul>';
    }

    replaceMarkup(nodes.adminList,
      '<div class="admin-list-head"><div><h2>' + tr('Брони') + '</h2><p>' + dateLabel(admin.date, dateWithDay) +
        '</p></div><button type="button" class="primary-button" data-action="admin-add" data-focus="admin-add">' +
        glyph('plus') + ' ' + tr('Новая бронь') + '</button></div>' +
      '<div class="admin-summary">' +
        '<div class="admin-summary-item"><strong>' + (tables.length - occupied) + '</strong><span>' + tr('Доступно на') + ' ' + timeRange(admin.time) + '</span></div>' +
        '<div class="admin-summary-item"><strong>' + occupied + '</strong><span>' + tr('Недоступно на') + ' ' + timeRange(admin.time) + '</span></div>' +
        '<div class="admin-summary-item"><strong>' + list.length + '</strong><span>' + tr('Броней за день') + '</span></div>' +
      '</div>' +
      (selectedTable ? '<div class="admin-table-filter"><span>' + tr('Столик') + ' ' + selectedTable.id + '</span>' +
        '<button type="button" data-action="clear-table-filter" data-focus="clear-table-filter">' + tr('Все столики') + '</button></div>' : '') +
      (intersectingVisits.length ? '<p class="admin-overlap">' + (intersectingVisits.length === 1 ? tr('Бронь столика на') + ' ' : tr('Брони столика на') + ' ') +
        intersectingVisits.join(', ') + '</p>' : '') +
      listMarkup);
  }

  const routeTitles = {
    home: tr('Ресторан Sera'), menu: tr('Меню — Sera'), 'season-menu': tr('Меню — Sera'),
    spaces: tr('Зал и терраса — Sera'), contacts: tr('Контакты — Sera'),
    booking: tr('Забронировать столик — Sera'), admin: tr('Управление залом — Sera'),
  };

  function showRoute(focusContent = true) {
    const hash = location.hash.slice(1);
    if (hash === 'main-content' && activeView) return;
    const key = hash.split('?')[0];
    const receipt = /^(receipt)\/([A-Za-z0-9_-]{20,100})$|^(reservation)\/(\d+)$/.exec(hash);
    if (key === 'admin' && role === 'guest') { location.replace('/login?next=%2F%23admin'); return; }
    if (key === 'admin' && role !== 'admin') { location.replace('/account'); return; }
    const requestedZone = /^booking\/(main|terrace)$/.exec(hash)?.[1];
    const route = Object.hasOwn(routeTitles, key) ? key : (requestedZone || receipt ? 'booking' : 'home');
    const view = { booking: 'guest', admin: 'admin', menu: 'menu' }[route] || 'home';
    const switchingView = activeView !== null && activeView !== view;
    const returningToGuest = activeView !== null && activeView !== 'guest' && view === 'guest';
    const returnPoint = activeView === 'guest' && view === 'home' ? history.state?.atelierBookingReturn : null;
    if (requestedZone && requestedZone !== guest.zone) {
      Object.assign(guest, { zone: requestedZone, tableId: null, chosen: false });
      rememberGuestVisit = true;
    }
    displayedReceipt = null;
    if (nodes.dialog.open) nodes.dialog.close();
    if (view !== 'guest') {
      if (bookingFromAdmin) {
        bookingFromAdmin = false;
        restoreGuestDraft(true);
      }
      clearTimeout(guestClockTimer);
    }
    if (activeView === 'menu' && view !== 'menu') window.atelierInlineMenu?.close();
    activeView = view;
    nodes.homeView.hidden = view !== 'home';
    nodes.menuView.hidden = view !== 'menu';
    nodes.guestView.hidden = view !== 'guest';
    if (nodes.adminView) nodes.adminView.hidden = view !== 'admin';
    nodes.hero.hidden = view !== 'home';
    if (nodes.quickBooking) nodes.quickBooking.hidden = view !== 'home';
    if (nodes.restaurantHeader) nodes.restaurantHeader.hidden = view === 'admin';
    nodes.switcher.hidden = view === 'admin';
    if (nodes.staffHeader) nodes.staffHeader.hidden = view !== 'admin';
    document.title = routeTitles[route];
    const navSection = route === 'contacts' ? route : view === 'home' ? 'home' : route;
    nodes.switcher.querySelectorAll('[data-nav]').forEach(link => {
      if (link.dataset.nav === navSection) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (view === 'guest') renderGuest(returningToGuest);
    if (view === 'home') {
      paintQuickBooking();
      if (quickNotice) quickNotice.hidden = true;
    }
    if (view === 'menu') {
      const open = window.atelierInlineMenu?.open();
      if (!open) { location.replace('/menu'); return; }
      if (switchingView) revealSection();
      void open.then(heading => {
        if (activeView !== 'menu' || !heading || !switchingView) return;
        animateBookingEntry(heading, 6, .55);
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      });
      return;
    }
    if (receipt) {
      if (receipt[3] && role === 'guest') { location.replace('/login?next=' + encodeURIComponent('/' + location.hash)); return; }
      loadDetails(receipt[1] ? '/api/reservations/receipt/' + receipt[2] : '/api/reservations/' + receipt[4]);
    }
    if (view === 'admin') renderAdmin();
    syncMobileBar();
    if (returnPoint) {
      const trigger = Object.hasOwn(ZONE_NAMES, returnPoint.zone)
        ? nodes.homeView.querySelector('a[href="#booking/' + returnPoint.zone + '"]')
        : nodes.quickBooking?.querySelector('[type="submit"]');
      if (trigger) {
        trigger.focus({ preventScroll: true });
        window.scrollTo({ top: returnPoint.top, behavior: 'instant' });
        return;
      }
    }
    const section = view === 'home' && route !== 'home' ? document.getElementById(route) : null;
    const container = section || (view === 'guest' ? nodes.guestView : view === 'admin' ? nodes.adminView : nodes.hero);
    const heading = container.querySelector('h1, h2') || (view === 'home' ? document.getElementById('home-title') : null);
    if (switchingView && heading && view !== 'admin') animateBookingEntry(heading, 6, .55);
    if (focusContent && heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    if (section) section.scrollIntoView({ block: 'start', behavior: 'instant' });
    else if (focusContent && (switchingView || route === 'home' || view === 'admin')) revealSection();
  }

  function revealSection() {
    if (window.scrollY) window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function openBookingFromHome(hash, zone) {
    history.replaceState({ ...history.state, atelierBookingReturn: { zone, top: window.scrollY } }, '');
    history.pushState({ fromAtelierBooking: true }, '', hash);
    showRoute();
  }

  let announceTimer;
  function announce(message) {
    clearTimeout(announceTimer);
    nodes.announcer.textContent = '';
    announceTimer = setTimeout(() => { nodes.announcer.textContent = message; }, 30);
  }

  function dialogHeading(title, subtitle, marker = '') {
    return '<button type="button" class="dialog-close" data-dialog-action="close" aria-label="' + tr('Закрыть') + '">' + glyph('close') + '</button>' +
      marker + '<h2 id="booking-dialog-title" class="dialog-title" tabindex="-1">' + title + '</h2>' +
      (subtitle ? '<p class="dialog-note">' + subtitle + '</p>' : '');
  }

  function showDialog(markup, focusSelector = '#booking-dialog-title') {
    const alreadyOpen = nodes.dialog.open;
    nodes.dialogContent.innerHTML = markup;
    if (!alreadyOpen) {
      lastDialogTrigger = document.activeElement;
      nodes.dialog.showModal();
      syncMobileBar();
    } else {
      animateBookingEntry(nodes.dialogContent, 5, .6);
    }
    nodes.dialogContent.querySelector(focusSelector)?.focus({ preventScroll: true });
  }

  function bookingFacts(booking) {
    const table = byTableId(booking.tableId);
    if (activeView === 'guest') {
      const fact = (label, value) => '<div><dt>' + tr(label) + '</dt><dd>' + value + '</dd></div>';
      return '<dl class="booking-dialog-summary visit-facts">' +
        fact('Дата', dateLabel(booking.date)) + fact('Время', timeRange(booking.time)) +
        fact('Столик', booking.tableId + ' · ' + ZONE_NAMES[table.zone]) + fact('Гости', people(booking.count)) + '</dl>';
    }
    return '<div class="booking-dialog-summary">' +
      '<p>' + glyph('calendar') + '<span>' + dateLabel(booking.date) + ' · ' + timeRange(booking.time) + '</span></p>' +
      '<p>' + glyph('table') + '<span>' + ZONE_NAMES[table.zone] + ' · ' + tr('столик') + ' ' + booking.tableId + ' · ' + tr(table.location) + '</span></p>' +
      '<p>' + glyph('users') + '<span>' + people(booking.count) + '</span></p>' +
    '</div>';
  }

  function openContact() {
    if (calendarKey !== calendarQuery()) {
      if (!pendingCalendar) renderGuest(true);
      return;
    }
    if (!slotIsFuture(guest.date, guest.time, restaurantClock())) {
      renderGuest();
      announce(tr('Это время уже прошло. Проверьте новую дату и время.'));
      return;
    }
    const table = selectedGuestTable();
    if (!table) {
      renderGuest();
      nodes.guestSummary.querySelector('#selection-title').focus({ preventScroll: true });
      announce(tr('Этот столик уже занят. Проверьте доступные варианты.'));
      return;
    }

    contactVisit = { ...guest };
    showDialog(dialogHeading(tr('Ваши контакты'), tr('Укажите имя и телефон для бронирования.')) + bookingFacts(contactVisit) +
      '<form class="contact-form" id="contact-form" novalidate>' +
        '<label class="contact-field"><span class="field-label">' + tr('Имя') + '</span>' +
          '<input name="name" autocomplete="name" placeholder="' + tr('Как к вам обращаться') + '" maxlength="64" required></label>' +
        '<label class="contact-field"><span class="field-label">' + tr('Телефон') + '</span>' +
          '<input name="phone" type="tel" autocomplete="tel" placeholder="+7 (___) ___-__-__" maxlength="24" required></label>' +
        '<p class="form-error" id="contact-error" role="alert" hidden></p>' +
        '<button type="submit" class="primary-button button-wide">' + tr('Подтвердить бронь') + ' ' + glyph('arrow-right') + '</button>' +
      '</form>', '[name="name"]');
    const savedContact = legacyContact || (bookingFromAdmin ? null : contactDraft);
    nodes.dialogContent.querySelector('[name="name"]').value = savedContact?.name ?? (bookingFromAdmin ? '' : document.documentElement.dataset.name || '');
    nodes.dialogContent.querySelector('[name="phone"]').value = savedContact?.phone ?? '';
  }

  function rememberContact(form) {
    if (legacyContact || bookingFromAdmin) return;
    contactDraft = { name: form.elements.name.value, phone: form.elements.phone.value };
  }

  function contactError(field, message) {
    const error = document.querySelector('#contact-error');
    error.textContent = message;
    error.hidden = false;
    if (!field) return;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', 'contact-error');
    field.focus();
  }

  function legacyReceipts() {
    const rows = legacyRows();
    if (!rows.length) return '';
    return '<details class="guest-receipts"><summary>' + tr('Прежние брони из этого браузера') + '</summary><p>' +
      tr('Вы можете проверить доступность и заново подтвердить свою запись.') + '</p>' +
      rows.map(r => '<button type="button" class="secondary-button" data-legacy="' + safe(r.id) + '">' +
        dateLabel(r.date) + ' · ' + r.time + ' · ' + tr('Столик') + ' ' + r.tableId + '</button>').join('') + '</details>';
  }

  const statusNames = {
    confirmed: 'Подтверждена', arrived: 'Гость пришёл', completed: 'Завершена', no_show: 'Не пришёл', cancelled: 'Отменена',
  };

  function actionButton(action, label, style = 'secondary-button') {
    return '<button type="button" class="' + style + '" data-dialog-action="' + action + '">' + tr(label) + '</button>';
  }

  function detailError(error) {
    const field = nodes.dialogContent.querySelector('[data-error]');
    if (field) { field.textContent = apiMessage(error); field.hidden = false; }
  }

  const errorField = '<p data-error class="form-error" role="alert" hidden></p>';

  function orderSummary(order) {
    if (!order) return '';
    const price = value => new Intl.NumberFormat(lang === 'kk' ? 'kk-KZ' : 'ru-KZ').format(value / 100) + ' ₸';
    return '<section class="linked-order"><h3>' + tr('Предзаказ') + ' №' + order.id + '</h3><ul>' +
      order.items.map(i => '<li>' + safe(lang === 'kk' ? i.name_kk : i.name_ru) + ' × ' + i.quantity +
        ' · ' + price(i.line_total_tiyn) + '</li>').join('') + '</ul><p>' + tr('Итого') + ' ' + price(order.total_tiyn) +
      ' · ' + tr(order.status === 'cancelled' ? 'Отменён' : 'Подтверждён') + '</p></section>';
  }

  function showDetails(mode = 'details') {
    const r = detailsRecord;
    if (!r) return;
    const isAdmin = detailEndpoint.startsWith('/api/admin/');
    const isToken = detailEndpoint.includes('/receipt/');
    const active = ['confirmed', 'arrived'].includes(r.status);
    const head = dialogHeading(tr(mode === 'cancel' ? 'Отменить бронь?' : mode === 'move' ? 'Перенести бронь' : 'Детали брони'), '') +
      '<p class="booking-code">' + tr('Бронь') + ' №' + r.id + ' · ' + tr(statusNames[r.status]) + '</p>' +
      '<p class="reservation-person"><strong>' + safe(r.name) + '</strong><span>' + safe(r.phone) + '</span></p>' + bookingFacts(r);
    if (mode === 'cancel' || mode === 'move') {
      const options = (values, value) => values.map(([key, label]) => '<option value="' + key + '"' +
        (String(key) === String(value) ? ' selected' : '') + '>' + label + '</option>').join('');
      const fields = mode === 'move' ? '<label>' + tr('Дата') + '<input required type="date" name="date" value="' + r.date +
        '" min="' + firstBookableDate(restaurantClock()) + '"></label><label>' + tr('Время') + '<select name="time">' +
        options(SLOT_TIMES.map(s => [s, s]), r.time) + '</select></label><label>' + tr('Гости') + '<input required type="number" min="1" max="8" name="guests" value="' + r.count +
        '"></label><label>' + tr('Столик') + '<select name="table_id">' + options(TABLES.map(t => [t.id, t.id + ' · ' +
        ZONE_NAMES[t.zone] + ' · ' + people(t.capacity)]), r.tableId) + '</select></label>' : '';
      showDialog(head + '<form id="detail-change" class="booking-edit" data-mode="' + mode + '">' + fields +
        '<label>' + tr('Причина') + '<input required maxlength="250" name="reason" autocomplete="off"></label>' +
        '<label class="confirm-choice"><input required type="checkbox" name="confirm">' +
        tr(mode === 'move' ? 'Подтверждаю перенос' : 'Подтверждаю отмену') + '</label>' + errorField +
        '<div class="dialog-actions">' + actionButton('details', 'Назад') + '<button class="' +
        (mode === 'cancel' ? 'danger-button' : 'primary-button') + '" type="submit">' +
        tr(mode === 'cancel' ? 'Отменить бронь' : 'Перенести бронь') + '</button></div></form>');
      return;
    }
    const actions = [];
    if (isAdmin) {
      actions.push(actionButton('show-table', 'Показать на схеме'));
      if (r.status === 'confirmed') {
        actions.push(actionButton('move', 'Перенести'), actionButton('arrived', 'Гость пришёл'), actionButton('no_show', 'Не пришёл'));
      }
      if (r.status === 'arrived') actions.push(actionButton('completed', 'Завершить визит'));
    } else if (isToken) {
      actions.push(role !== 'guest' ? actionButton('claim', 'Привязать к моему кабинету', 'primary-button') :
        '<a class="secondary-button" href="/login?next=' + encodeURIComponent('/' + location.hash) + '">' +
          tr('Войти и привязать бронь') + '</a>');
    } else if (r.status === 'confirmed' && futureVisit(r)) {
      actions.push('<a class="primary-button" href="/cart?reservation_id=' + r.id + '">' + tr('Перейти к предзаказу') + '</a>');
    }
    if (active) actions.push(actionButton('cancel', 'Отменить бронь', 'danger-button'));
    showDialog(head + (r.change_reason ? '<p>' + tr('Причина') + ' · ' + safe(r.change_reason) + '</p>' : '') +
      orderSummary(r.order) + errorField + '<div class="dialog-actions">' + actions.join('') + '</div>');
  }

  function futureVisit(r) {
    return slotIsFuture(r.date, r.time, restaurantClock());
  }

  let detailVersion = 0;
  async function loadDetails(endpoint, routeHash = location.hash) {
    const version = ++detailVersion;
    try {
      const result = await api(endpoint);
      if (version !== detailVersion || routeHash !== location.hash) return;
      displayedReceipt = /^#(?:receipt|reservation)\//.test(routeHash) ? routeHash : null;
      detailEndpoint = endpoint;
      detailsRecord = toView(result);
      showDetails();
    } catch (error) {
      if (version === detailVersion && routeHash === location.hash) showDialog(dialogHeading(tr('Детали брони'), safe(apiMessage(error))));
    }
  }

  async function saveDetails(form) {
    if (pendingSave) return;
    const move = form.dataset.mode === 'move';
    const values = Object.fromEntries(new FormData(form));
    const body = { confirm: true, reason: values.reason.trim() };
    if (move) Object.assign(body, { date: values.date, time: values.time, guests: Number(values.guests), table_id: values.table_id });
    pendingSave = true;
    form.querySelector('[type=submit]').disabled = true;
    try {
      const r = await api(detailEndpoint + (move ? '' : '/cancel'), move ? 'PATCH' : 'POST', body);
      if (activeView === 'admin') { admin.date = r.date; admin.zone = r.zone; admin.tableId = null; }
      changed();
      if (nodes.dialog.open && form.isConnected) await loadDetails(detailEndpoint);
    } catch (error) { detailError(error); }
    finally { pendingSave = false; if (form.isConnected) form.querySelector('[type=submit]').disabled = false; }
  }

  async function createReservation(form) {
    if (pendingSave || !contactVisit) return;
    rememberContact(form);
    const name = form.elements.name.value.trim();
    const phone = form.elements.phone.value.trim();
    if (name.length < 2 || !/\p{L}/u.test(name)) {
      contactError(form.elements.name, tr('Введите имя из двух или более символов.')); return;
    }
    if (!/^\+?[\d\s().-]+$/.test(phone) || !/^\d{10,15}$/.test(phone.replace(/\D/g, ''))) {
      contactError(form.elements.phone, tr('Введите телефон с кодом страны или города.')); return;
    }
    const visit = contactVisit;
    const asAdmin = bookingFromAdmin;
    const submit = form.querySelector('[type="submit"]');
    pendingSave = true;
    submit.setAttribute('aria-disabled', 'true');
    try {
      const r = toView(await api(asAdmin ? '/api/admin/reservations' : '/api/reservations', 'POST', {
        name, phone, date: visit.date, time: visit.time, table_id: visit.tableId, guests: visit.count,
      }));
      Object.assign(admin, { date: r.date, time: r.time, zone: r.zone, tableId: null });
      legacyContact = null;
      if (!asAdmin) {
        contactDraft = null;
        clearGuestDraft();
      }
      const verified = new URLSearchParams(calendarKey);
      if (verified.get('date') === r.date && overlaps(r, r.tableId, verified.get('time'))) {
        calendar.statuses[r.tableId] = 'reserved';
      }
      changed();
      if (!nodes.dialog.open || !form.isConnected) return;
      const manage = new URL(r.manage_url, location.origin);
      const link = '<p class="booking-receipt-link"><a href="' + safe(r.manage_url) + '">' +
        tr('Открыть бронь') + '</a></p>';
      const secret = r.owner_id == null ? '<label class="contact-field"><span class="field-label">' +
        tr('Сохраните закрытую ссылку для просмотра и отмены') + '</span><input aria-label="' +
        tr('Закрытая ссылка') + '" readonly value="' + safe(manage.href) + '" data-receipt-link></label>' : '';
      showDialog(dialogHeading(tr('Бронь подтверждена'), '', '<span class="confirm-mark">' + glyph('check') + '</span>') +
        '<p class="booking-code">' + tr('Номер брони') + ' ' + r.id + '</p>' + bookingFacts(r) + secret + link +
        actionButton(asAdmin ? 'finish-admin' : 'close', asAdmin ? 'Перейти к броням' : 'Готово', 'primary-button button-wide'));
      announce(tr('Бронь подтверждена') + ' №' + r.id);
    } catch (error) {
      if (nodes.dialog.open && form.isConnected) {
        contactError(null, apiMessage(error));
        if (Array.isArray(error.alternatives)) {
          form.querySelector('.booking-alternatives')?.remove();
          const options = document.createElement('div');
          options.className = 'booking-alternatives';
          for (const option of error.alternatives) {
            const button = document.createElement('button');
            button.className = 'secondary-button time-alternative';
            button.type = 'button';
            button.textContent = dateLabel(option.date) + ' · ' + option.time + ' · ' + ZONE_NAMES[option.zone] + ' · ' + tr('Столик') + ' ' + option.table_id;
            button.addEventListener('click', async () => {
              const changes = { date: option.date, time: option.time, zone: option.zone, tableId: option.table_id, chosen: true };
              const key = calendarQuery({ ...guest, ...changes });
              const ready = await updateGuestVisit(changes);
              if (!form.isConnected || !nodes.dialog.open || key !== calendarQuery()) return;
              if (!ready || guest.tableId !== option.table_id || guest.time !== option.time || guest.date !== option.date) {
                contactError(null, tr('Этот вариант уже недоступен.'));
                return;
              }
              history.replaceState(history.state, '', '#booking/' + guest.zone);
              contactVisit = { ...guest };
              options.remove();
              form.querySelector('.form-error').hidden = true;
              const facts = nodes.dialogContent.querySelector('.booking-dialog-summary');
              facts.outerHTML = bookingFacts(contactVisit);
              form.querySelector('[type="submit"]').focus({ preventScroll: true });
            });
            options.append(button);
          }
          form.querySelector('.form-error').after(options);
        }
      }
      if (error.status === 409) invalidate(true);
    } finally { pendingSave = false; submit.removeAttribute('aria-disabled'); }
  }


  document.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"], a[data-inline-menu]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link?.hash === '#main-content') {
      event.preventDefault();
      const main = document.getElementById('main-content');
      main.focus({ preventScroll: true });
      main.scrollIntoView({ block: 'start' });
      return;
    }
    const zone = /^#booking\/(main|terrace)$/.exec(link.hash)?.[1];
    const inlineMenu = link.hasAttribute('data-inline-menu') && window.atelierInlineMenu;
    if (activeView === 'home' && zone && nodes.homeView.contains(link)) {
      event.preventDefault();
      openBookingFromHome(link.hash, zone);
      return;
    }
    if (activeView === 'guest' && link.matches('.back-link') && history.state?.fromAtelierBooking) {
      event.preventDefault();
      history.back();
      return;
    }
    if (!inlineMenu && !zone && !Object.hasOwn(routeTitles, link.hash.slice(1))) return;
    event.preventDefault();
    const destination = inlineMenu ? window.atelierInlineMenu.href() : link.hash;
    if (destination !== location.hash) history.pushState(null, '', destination);
    showRoute();
  });
  window.addEventListener('hashchange', () => showRoute());

  nodes.quickBooking?.addEventListener('change', () => {
    quickNotice.hidden = true;
    const date = quickFields.date.value;
    const clock = restaurantClock();
    if (!validDate(date) || date < firstBookableDate(clock)) return;
    const { time } = nextBookableVisit(date, quickFields.time.value, clock);
    paintQuickBookingTimes(date, time, clock);
    saveQuickBookingVisit(date, time);
  });

  nodes.quickBooking?.addEventListener('submit', event => {
    event.preventDefault();
    const date = quickFields.date.value;
    const time = quickFields.time.value;
    const clock = restaurantClock();
    quickFields.date.min = firstBookableDate(clock);
    if (!validDate(date) || date < quickFields.date.min) {
      quickFields.date.reportValidity();
      return;
    }
    if (!slotIsFuture(date, time, clock)) {
      paintQuickBookingTimes(date, nextBookableVisit(date, time, clock).time, clock);
      quickNotice.hidden = false;
      quickFields.time.focus();
      return;
    }
    saveQuickBookingVisit(date, time);
    openBookingFromHome('#booking');
  });

  document.querySelectorAll('#guest-view button[data-zone], #admin-view button[data-zone]').forEach(button => {
    button.addEventListener('click', () => {
      const isGuest = button.closest('#guest-view') !== null;
      const current = isGuest ? guest : admin;
      if (current.zone === button.dataset.zone) return;
      current.zone = button.dataset.zone;
      current.tableId = null;
      if (isGuest) {
        guest.chosen = false;
        history.replaceState(history.state, '', '#booking/' + guest.zone);
        updateGuestVisit({});
      } else renderAdmin();
    });
  });

  nodes.guestForm.addEventListener('change', async event => {
    if (event.target.id === 'guest-count') {
      const count = Number(event.target.value);
      if (await updateGuestVisit({ count }) && count === guest.count) {
        announce(people(count) + '. ' + nodes.guestSummary.querySelector('#selection-title').textContent + '.');
      }
      return;
    }
    if (event.target.id !== 'guest-date') return;
    const minimum = firstBookableDate(restaurantClock());
    if (validDate(event.target.value) && event.target.value >= minimum) {
      const date = event.target.value;
      if (await updateGuestVisit({ date }) && date === guest.date) {
        announce(dateLabel(date) + '. ' + nodes.guestSummary.querySelector('#selection-title').textContent + '.');
      }
      return;
    }
    event.target.value = guest.date;
    announce(tr('Выберите дату начиная с') + ' ' + dateLabel(minimum) + '.');
  });

  nodes.guestForm.addEventListener('click', async event => {
    if (event.target.id === 'guest-date' && event.isTrusted && event.detail > 0) {
      try { event.target.showPicker?.(); } catch { /* Native input remains available in embedded pages. */ }
      return;
    }
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.action === 'toggle-times') {
      showAllTimes = !showAllTimes;
      updateGuestVisit({});
      return;
    }
    if (button.dataset.time) {
      const time = button.dataset.time;
      if (await updateGuestVisit({ time }) && time === guest.time) {
        announce(timeRange(time) + '. ' + nodes.guestSummary.querySelector('#selection-title').textContent + '.');
      }
    }
  });

  nodes.guestSummary.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.action === 'book') openContact();
    if (button.dataset.action === 'change-date') nodes.guestForm.querySelector('#guest-date').focus();
    if (button.dataset.visitTable) {
      if (calendarKey !== calendarQuery()) return;
      const { visitTable, visitDate, visitTime } = button.dataset;
      const table = byTableId(visitTable);
      if (!table || table.capacity < guest.count || !slotIsFuture(visitDate, visitTime, restaurantClock())) {
        renderGuest();
        nodes.guestSummary.querySelector('#selection-title').focus();
        announce(tr('Этот вариант уже недоступен. Список свободных мест обновлён.'));
        return;
      }
      history.replaceState(history.state, '', '#booking/' + table.zone);
      const ready = await updateGuestVisit({ tableId: visitTable, date: visitDate, time: visitTime, zone: table.zone, chosen: true });
      if (!ready || guest.tableId !== visitTable || guest.date !== visitDate || guest.time !== visitTime) {
        announce(tr('Этот вариант уже недоступен. Список свободных мест обновлён.'));
        return;
      }
      nodes.guestSummary.querySelector('[data-action="book"]')?.focus();
      announce(dateLabel(visitDate) + ', ' + visitTime + '. ' + ZONE_NAMES[table.zone] + ', ' + tr('выбран столик') + ' ' + visitTable + '.');
    }
    if (button.dataset.action === 'reload' && !pendingCalendar) renderGuest(true);
    if (button.dataset.legacy) {
      const old = legacyRows().find(r => r.id === button.dataset.legacy);
      if (!old) return;
      const zone = byTableId(old.tableId).zone;
      history.replaceState(history.state, '', '#booking/' + zone);
      const ready = await updateGuestVisit({ date: old.date, time: old.time, count: old.count, tableId: old.tableId, zone, chosen: true });
      if (ready && guest.tableId === old.tableId && guest.date === old.date && guest.time === old.time) { legacyContact = old; openContact(); }
      else announce(tr('Этот столик уже занят. Проверьте доступные варианты.'));
    }
  });

  nodes.mobileBar?.querySelector('[data-action="book"]').addEventListener('click', openContact);
  nodes.guestFloor.addEventListener('focusin', event => {
    if (event.target.dataset.tableId) keepTableAboveBar(event.target.dataset.tableId);
  });
  mobileLayout.addEventListener('change', () => {
    placeGuestSummary();
    syncMobileBar();
  });

  nodes.adminControls?.addEventListener('change', event => {
    if (event.target.id === 'admin-date' && validDate(event.target.value) && event.target.value !== admin.date) {
      admin.date = event.target.value;
      admin.tableId = null;
    }
    if (event.target.id === 'admin-time' && SLOT_TIMES.includes(event.target.value)) admin.time = event.target.value;
    renderAdmin();
  });

  nodes.adminControls?.addEventListener('click', event => {
    const button = event.target.closest('[data-day]');
    if (!button) return;
    const date = shiftDate(admin.date, Number(button.dataset.day));
    if (!validDate(date)) return;
    admin.date = date;
    admin.tableId = null;
    renderAdmin();
  });

  nodes.adminList?.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.action === 'reload') renderAdmin(true);
    if (button.dataset.action === 'admin-add') {
      bookingFromAdmin = true;
      Object.assign(guest, nextBookableVisit(admin.date, admin.time, restaurantClock()),
        { zone: admin.zone, tableId: admin.tableId, count: 2, chosen: Boolean(admin.tableId) });
      location.hash = 'booking';
    }
    if (button.dataset.action === 'clear-table-filter') {
      admin.tableId = null;
      renderAdmin();
      nodes.adminList.querySelector('[data-action="admin-add"]')?.focus({ preventScroll: true });
    }
    if (button.dataset.reservation) {
      loadDetails('/api/admin/reservations/' + button.dataset.reservation);
    }
  });

  nodes.dialogContent.addEventListener('submit', event => {
    event.preventDefault();
    if (event.target.id === 'contact-form') createReservation(event.target);
    if (event.target.id === 'detail-change') saveDetails(event.target);
  });

  nodes.dialogContent.addEventListener('input', event => {
    if (event.target.form?.id === 'contact-form') rememberContact(event.target.form);
    event.target.removeAttribute('aria-invalid');
    const error = nodes.dialogContent.querySelector('.form-error');
    if (error) error.hidden = true;
  });

  nodes.dialogContent.addEventListener('click', async event => {
    if (event.target.matches('[data-receipt-link]')) event.target.select();
    const button = event.target.closest('[data-dialog-action]');
    if (!button || pendingSave) return;
    const action = button.dataset.dialogAction;
    if (['close', 'finish-admin'].includes(action)) {
      nodes.dialog.close();
      if (action === 'finish-admin') location.hash = 'admin';
      return;
    }
    if (['details', 'cancel', 'move'].includes(action)) { showDetails(action); return; }
    if (action === 'show-table') {
      const r = detailsRecord;
      Object.assign(admin, { date: r.date, time: r.time, zone: r.zone, tableId: r.tableId });
      nodes.dialog.close();
      await renderAdmin();
      nodes.adminFloor.querySelector('[data-table-id="' + r.tableId + '"]')?.focus();
      return;
    }
    if (['arrived', 'completed', 'no_show'].includes(action)) {
      showDialog(dialogHeading(tr('Изменить статус?'), tr(statusNames[action])) + bookingFacts(detailsRecord) + errorField +
        '<div class="dialog-actions">' + actionButton('details', 'Назад') + actionButton('status-' + action, 'Подтвердить', 'primary-button') + '</div>');
      return;
    }
    if (action !== 'claim' && !action.startsWith('status-')) return;
    pendingSave = true;
    button.disabled = true;
    try {
      if (action === 'claim') {
        const r = await api(detailEndpoint + '/claim', 'POST');
        location.hash = 'reservation/' + r.id;
      } else {
        await api(detailEndpoint + '/status', 'POST', { status: action.slice(7), confirm: true });
        changed();
        if (nodes.dialog.open && button.isConnected) await loadDetails(detailEndpoint);
      }
    } catch (error) { detailError(error); }
    finally { pendingSave = false; button.disabled = false; }
  });

  const journalFilters = document.getElementById('journal-filters');
  if (journalFilters) {
    journalFilters.elements.status.innerHTML = '<option value="">' + tr('Все статусы') + '</option>' +
      Object.entries(statusNames).map(([key, name]) => '<option value="' + key + '">' + tr(name) + '</option>').join('');
    journalFilters.addEventListener('input', () => renderAdmin());
    journalFilters.addEventListener('submit', event => event.preventDefault());
  }
  nodes.dialog.addEventListener('cancel', event => { if (pendingSave) event.preventDefault(); });

  nodes.dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;
    const controls = Array.from(nodes.dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
      .filter(control => control.tabIndex >= 0 && !control.matches(':disabled') && !control.closest('[inert], [hidden]')
        && control.getClientRects().length > 0 && getComputedStyle(control).visibility === 'visible');
    const first = controls[0];
    const last = controls.at(-1);
    const boundary = event.shiftKey ? first : last;
    if (boundary && document.activeElement === boundary) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });

  nodes.dialog.addEventListener('close', () => {
    contactVisit = null;
    legacyContact = null;
    if (displayedReceipt === location.hash && !nodes.dialog.open) history.replaceState(history.state, '', '#booking/' + guest.zone);
    syncMobileBar();
    if (lastDialogTrigger?.isConnected && !lastDialogTrigger.disabled
      && !lastDialogTrigger.closest('[hidden]')) {
      lastDialogTrigger.focus({ preventScroll: true });
    } else if (activeView === 'guest') {
      document.getElementById('guest-title').focus({ preventScroll: true });
    } else if (activeView === 'admin') {
      nodes.adminList.querySelector('[data-action="admin-add"]')?.focus({ preventScroll: true });
    }
    lastDialogTrigger = null;
  });

  channel?.addEventListener('message', () => invalidate(true));
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    restoreGuestDraft();
    invalidate();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) invalidate(); });
  window.setInterval(() => { if (!document.hidden && !nodes.dialog.open) invalidate(); }, 30000);

  showRoute(false);
})();
