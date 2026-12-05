// Строка операции и жесты — общие для ленты (7.3) и истории счёта (7.4).

import { money, esc } from './fmt.js';
import { iconTile, categoryColors } from './icons.js';

// op — строка v_ops или неотправленная операция из очереди (у неё нет названий — берём из refs).
// perspective — id счёта, с точки зрения которого показываем перевод (история счёта):
//   пришло на этот счёт → «+зачисление», ушло с него → «−списание».
// eq — валюта «≈ …» под суммой (лента — выбранная, главная — бат); берётся op.amount_cur из базы
export function opRowHtml(op, { pending = false, perspective = null, refs = null, eq = 'THB' } = {}) {
  const acc = (id) => refs?.accounts.find((a) => a.id === id);
  const cat = refs?.categories.find((c) => c.id === op.category_id);
  const account = op.account_name ?? acc(op.account_id)?.name ?? '—';
  const toAccount = op.to_account_name ?? acc(op.to_account_id)?.name ?? '—';
  const toCurrency = op.to_currency ?? acc(op.to_account_id)?.currency;

  let title; let sub; let icon; let colors = categoryColors(null); let main; let second = ''; let amtClass = 'amt-neutral';

  if (op.kind === 'expense' || op.kind === 'income') {
    title = op.category_name ?? cat?.name ?? 'Категория';
    icon = op.category_icon ?? cat?.icon;
    colors = categoryColors(cat ?? { kind: op.kind, spend_type: op.spend_type });
    main = (op.kind === 'expense' ? '−' : '+') + money(op.amount, op.currency);
    amtClass = op.kind === 'expense' ? 'amt-exp' : 'amt-inc';
    const eqAmount = op.amount_cur ?? (eq === 'THB' ? op.amount_thb : eq === 'RUB' ? op.amount_rub : null);
    if (op.currency !== eq && eqAmount != null) second = `≈ ${money(eqAmount, eq, { whole: true })}`;
    sub = account;
  } else if (op.kind === 'transfer') {
    title = 'Перевод';
    icon = 'transfer';
    sub = `${account} → ${toAccount}`;
    if (perspective && perspective === op.to_account_id) {
      main = `+${money(op.to_amount, toCurrency)}`;
      second = `с ${account}`;
    } else if (perspective) {
      main = `−${money(op.amount, op.currency)}`;
      second = `на ${toAccount}`;
    } else {
      main = `+${money(op.to_amount, toCurrency)}`;
      second = `−${money(op.amount, op.currency)}`;
    }
  } else {
    title = op.kind === 'opening' ? 'Начальный остаток' : 'Корректировка остатка';
    icon = op.kind === 'opening' ? 'opening' : 'adjustment';
    main = money(op.amount, op.currency, { sign: op.kind === 'adjustment' });
    sub = account;
  }
  if (op.comment) sub += ` · ${op.comment}`;

  const badge = pending
    ? (op._status === 'error'
      ? `<span class="badge bad">ошибка: ${esc(op._error)}</span>`
      : '<span class="badge warn">не отправлено</span>')
    : '';

  return `
    <div class="op-swipe" data-id="${op.id}" data-kind="${op.kind}" data-account="${op.account_id}"${pending ? ' data-pending' : ''}>
      <button type="button" class="op-del" data-del="${op.id}">Удалить</button>
      <div class="op-row">
        ${iconTile(icon, colors)}
        <div class="op-main"><div class="op-title">${esc(title)}</div><div class="op-sub">${esc(sub)}</div>${badge}</div>
        <div class="op-sum"><div class="${amtClass}">${esc(main)}</div>${second ? `<div class="op-eq">${esc(second)}</div>` : ''}</div>
      </div>
    </div>`;
}

// Свайп влево открывает «Удалить», тап — onOpen(wrap). onDelete(id, isPending) — по кнопке.
export function bindOpRows(listEl, { onOpen, onDelete }) {
  let opened = null;
  const close = (el) => {
    if (el) el.querySelector('.op-row').style.transform = '';
    if (opened === el) opened = null;
  };

  listEl.querySelectorAll('.op-swipe').forEach((wrap) => {
    const row = wrap.querySelector('.op-row');
    let x0 = 0; let y0 = 0; let dx = 0; let dragging = false;

    row.addEventListener('touchstart', (e) => {
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; dragging = false;
      if (opened && opened !== wrap) close(opened);
    }, { passive: true });
    row.addEventListener('touchmove', (e) => {
      const mx = e.touches[0].clientX - x0;
      const my = e.touches[0].clientY - y0;
      if (!dragging && Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my)) dragging = true;
      if (dragging) {
        dx = Math.min(0, Math.max(-96, mx + (opened === wrap ? -88 : 0)));
        row.style.transition = 'none';
        row.style.transform = `translateX(${dx}px)`;
      }
    }, { passive: true });
    row.addEventListener('touchend', () => {
      row.style.transition = '';
      if (!dragging) return;
      if (dx < -50) { row.style.transform = 'translateX(-88px)'; opened = wrap; } else close(wrap);
    });

    row.addEventListener('click', () => {
      if (dragging) { dragging = false; return; }
      if (opened === wrap) { close(wrap); return; }
      onOpen(wrap);
    });
  });

  listEl.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', () => {
    const wrap = btn.closest('.op-swipe');
    onDelete(btn.dataset.del, wrap.hasAttribute('data-pending'));
  }));
}

// Куда ведёт тап по операции
export function openOperation(wrap, pendingList = []) {
  if (wrap.hasAttribute('data-pending')) {
    const p = pendingList.find((x) => x.id === wrap.dataset.id);
    alert(p?._status === 'error'
      ? `База не приняла операцию: ${p._error}\n\nУдалите её свайпом влево и внесите заново.`
      : 'Операция ещё не отправлена — уйдёт в базу, когда появится сеть. Изменить можно после отправки.');
    return;
  }
  const kind = wrap.dataset.kind;
  if (kind === 'transfer') location.hash = `#transfer/${wrap.dataset.id}`;
  else if (kind === 'opening' || kind === 'adjustment') location.hash = `#account/${wrap.dataset.account}`;
  else location.hash = `#edit/${wrap.dataset.id}`;
}
