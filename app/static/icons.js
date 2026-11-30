const iconNames = {
  calendar: 'calendar_today',
  users: 'groups',
  clock: 'schedule',
  minus: 'remove',
  plus: 'add',
  'arrow-right': 'arrow_forward',
  'chevron-left': 'chevron_left',
  'chevron-right': 'chevron_right',
  check: 'check',
  close: 'close',
  phone: 'call',
  table: 'table_restaurant',
  'map-pin': 'location_on',
};

window.icon = function icon(name, className = '') {
  const glyph = iconNames[name];
  if (!glyph) return '';

  return `<span class="ui-icon ${className}" aria-hidden="true">${glyph}</span>`;
};
