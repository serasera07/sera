(function () {
    'use strict';

    const tr = window.bookingTranslate;
    const tables = window.floorPlanTables;

    const roomDetails = {
        main: `
            <div class="floor-plan-architecture" aria-hidden="true">
                <div class="floor-plan-bar"><span>${tr('Бар')}</span></div>
                <div class="floor-plan-windows"><span>${tr('Окна')}</span></div>
                <div class="floor-plan-plant floor-plan-plant--northwest"></div>
                <div class="floor-plan-plant floor-plan-plant--southwest"></div>
                <div class="floor-plan-plant floor-plan-plant--northeast"></div>
                <div class="floor-plan-entrance"><span>${tr('Вход')}</span></div>
            </div>`,
        terrace: `
            <div class="floor-plan-architecture" aria-hidden="true">
                <div class="floor-plan-trellis"><span>${tr('Пергола')}</span></div>
                <div class="floor-plan-plant floor-plan-plant--west"></div>
                <div class="floor-plan-plant floor-plan-plant--east"></div>
                <div class="floor-plan-plant floor-plan-plant--northwest"></div>
                <div class="floor-plan-plant floor-plan-plant--northeast"></div>
                <div class="floor-plan-plant floor-plan-plant--southeast"></div>
                <div class="floor-plan-entrance"><span>${tr('Из зала')}</span></div>
            </div>`,
    };

    const statuses = {
        available: 'Свободен',
        reserved: 'Занят',
        unavailable: 'Мало мест',
    };

    function chairPositions(table) {
        if (table.shape === 'round') {
            return table.capacity === 2
                ? ['top-center', 'bottom-center']
                : ['top-center', 'bottom-center', 'left', 'right'];
        }

        const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
        if (table.capacity >= 6) corners.push('top-center', 'bottom-center');
        if (table.capacity === 8) corners.push('left', 'right');
        return corners;
    }

    // The server renders hall furniture for the first paint and templates for the terrace.
    const paperModels = new Map(Array.from(document.querySelectorAll('[data-paper-model]'),
        model => [model.dataset.paperModel, model.innerHTML]));

    function renderFloorPlan(element, {
        zone = 'main',
        selectedId = null,
        getStatus = () => 'available',
        onSelect = () => {},
        selectReserved = false,
    } = {}) {
        const roomClass = zone === 'terrace' ? 'terrace' : 'main';
        const guestPlan = element.id === 'guest-floor';
        const label = roomClass === 'terrace' ? 'Схема террасы' : 'Схема основного зала';
        const existingCanvas = element.querySelector(`.floor-plan-canvas--${roomClass}`);
        const canvas = existingCanvas || document.createElement('div');
        if (!existingCanvas) {
            canvas.className = `floor-plan-canvas floor-plan-canvas--${roomClass}`;
            canvas.setAttribute('role', 'group');
            canvas.setAttribute('aria-label', tr(label));
            if (!guestPlan) canvas.innerHTML = roomDetails[roomClass];
        }
        if (guestPlan && !canvas.querySelector('.paper-defs')) {
            canvas.insertAdjacentHTML('afterbegin', `<svg class="paper-defs" aria-hidden="true" focusable="false"><defs>
                <pattern id="guest-table-hatch" width="6" height="6" patternUnits="userSpaceOnUse">
                    <path d="M-1 1l2-2M0 6l6-6m-1 7 2-2" fill="none" stroke="#998a76" stroke-width=".8"/>
                </pattern>
            </defs></svg>`);
        }
        const existingButtons = new Map(Array.from(canvas.querySelectorAll('[data-table-id]'),
            button => [button.dataset.tableId, button]));

        for (const table of tables.filter((entry) => entry.zone === roomClass)) {
            const status = getStatus(table);
            const selected = table.id === selectedId && (status === 'available' || selectReserved);
            const enabled = status === 'available' || (status === 'reserved' && selectReserved);
            const seats = `${table.capacity} ${tr(table.capacity > 4 ? 'мест' : 'места')}`;
            const existingButton = existingButtons.get(table.id);
            const button = existingButton || document.createElement('button');
            if (!existingButton) {
                button.type = 'button';
                button.dataset.tableId = table.id;
                button.dataset.capacity = table.capacity;
                button.style.setProperty('--table-x', `${guestPlan ? table.guestX : table.x}%`);
                button.style.setProperty('--table-y', `${guestPlan ? table.guestY : table.y}%`);
                button.innerHTML = guestPlan ? paperModels.get(table.id) : `
                    ${chairPositions(table).map((position) => `<span class="floor-plan-chair floor-plan-chair--${position}" aria-hidden="true"></span>`).join('')}
                    <span class="floor-plan-tabletop" aria-hidden="true">
                        <span class="floor-plan-table-number">${table.id}</span>
                        <span class="floor-plan-table-seats">${seats}</span>
                    </span>
                    <span class="floor-plan-table-check" aria-hidden="true"></span>`;
                canvas.append(button);
            }
            const classes = `floor-plan-table floor-plan-table--${table.shape} floor-plan-table--${status}`;
            const description = `${tr('Столик')} ${table.id}, ${seats}. ${tr(table.location)}. ${tr(statuses[status])}.`;
            if (button.className !== classes) button.className = classes;
            if (button.getAttribute('aria-label') !== description) button.setAttribute('aria-label', description);
            if (guestPlan && button.title !== description) button.title = description;
            if (button.getAttribute('aria-pressed') !== String(selected)) button.setAttribute('aria-pressed', String(selected));
            if (button.disabled !== !enabled) button.disabled = !enabled;
            button.onclick = () => onSelect(table);
        }

        if (!existingCanvas) {
            const wrapper = document.createElement('div');
            wrapper.className = guestPlan ? 'floor-plan floor-plan--paper' : 'floor-plan';
            wrapper.append(canvas);
            element.replaceChildren(wrapper);
        }
    }

    window.floorPlanTables = tables;
    window.renderFloorPlan = renderFloorPlan;
}());
