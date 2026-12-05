// Перевод между своими счетами (7.5): покупка валюты, снятие наличных, перевод.
// Одна операция transfer: −amount со счёта «откуда», +to_amount на счёт «куда».
// Комиссия банка — отдельный расход в служебной категории «Комиссии» со ссылкой на перевод.
// Новый перевод идёт через очередь (работает без сети), изменение и удаление — только онлайн.

import { money, esc, curSym, parseAmount } from './fmt.js';
import { svgIcon } from './icons.js';
import { enqueue } from './queue.js';
import { loadOp, updateOp, deleteOp } from './data.js';
import { todayIso } from './rates.js';

// «Покупка юаней», «Покупка долларов»…
const GENITIVE = { CNY: 'юаней', USD: 'долларов', THB: 'батов', RUB: 'рублей', EUR: 'евро', KZT: 'тенге', USDT: 'USDT' };

function transferLabel(from, to) {
  if (!from || !to) return 'Перевод';
  if (to.kind === 'cash') return 'Снятие наличных';
  if (from.currency !== to.currency) return `Покупка ${GENITIVE[to.currency] ?? to.currency}`;
  return 'Между своими счетами';
}

const fmtRate = (x) => x.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: x < 1 ? 4 : 2 });

// Курс сделки и сравнение с рыночным. Только подсказка на экране (как «≈ ₽…» при вводе):
// считается по курсам, сохранённым на телефоне, ничего из неё не записывается.
function rateInfo(from, to, amount, toAmount, latestRates) {
  if (!from || !to || from.currency === to.currency || !(amount > 0) || !(toAmount > 0)) return null;
  const r = (c) => (c === 'RUB' ? 1 : latestRates?.[c]?.rate);
  const rf = r(from.currency);
  const rt = r(to.currency);
  // «1 ¥ = 12,11 ₽»: слева более «дорогая» валюта
  const toIsBase = rf && rt ? rt >= rf : toAmount <= amount;
  const deal = toIsBase
    ? `1 ${curSym(to.currency) ?? to.currency} = ${fmtRate(amount / toAmount)} ${curSym(from.currency) ?? from.currency}`
    : `1 ${curSym(from.currency) ?? from.currency} = ${fmtRate(toAmount / amount)} ${curSym(to.currency) ?? to.currency}`;
  if (!rf || !rt) return { deal, market: null };
  const marketCost = toAmount * rt / rf;              // столько стоило бы полученное по рыночному курсу
  const diff = amount - marketCost;                   // > 0 — заплатили больше рынка
  return {
    deal,
    market: `По рыночному курсу было бы ${money(marketCost, from.currency, { whole: true })} — вышло на ${money(Math.abs(diff), from.currency, { whole: true })} ${diff > 0 ? 'дороже' : 'выгоднее'}`,
    better: diff <= 0,
  };
}

const toInputStr = (n) => (n == null ? '' : String(n).replace('.', ','));

export function screenTransfer(state, { id = null, fromId = null } = {}) {
  const back = id ? '#feed' : fromId ? `#account/${fromId}` : '#accounts';
  const backLabel = id ? 'Лента' : fromId ? 'Счёт' : 'Счета';
  const topbar = (title) => `<div class="topbar topbar-left"><a href="${back}" class="topbar-link">‹ ${backLabel}</a><span class="topbar-title">${esc(title)}</span></div>`;

  return {
    keep: true,
    hideNav: true,
    navActive: 'accounts',
    html: `<div id="tr-root"><p class="muted">${id ? 'Загружаю перевод…' : ''}</p></div>`,
    bind(root, ctx) {
      const box = root.querySelector('#tr-root');
      if (!id) { mount(null); return undefined; }
      if (!navigator.onLine) {
        box.innerHTML = topbar('Перевод') + '<section class="card"><p class="muted">Нет сети. Изменять и удалять переводы можно только онлайн.</p></section>';
        return undefined;
      }
      loadOp(id).then((op) => {
        if (!op || op.kind !== 'transfer') { box.innerHTML = topbar('Перевод') + '<section class="card"><p class="muted">Перевод не найден.</p></section>'; return; }
        mount(op);
      }).catch((e) => {
        box.innerHTML = topbar('Перевод') + `<section class="card"><p class="bad">${esc(e.message)}</p></section>`;
      });
      return undefined;

      function mount(op) {
        const refs = ctx.state.refs;
        const accounts = (refs?.accounts ?? []).filter((a) => !a.archived_at || (op && [op.account_id, op.to_account_id].includes(a.id)));
        const feeCat = refs?.categories.find((c) => c.system_key === 'bank_fee');
        if (accounts.length < 2) {
          box.innerHTML = topbar('Перевод') + '<section class="card"><p class="muted">Для перевода нужно хотя бы два счёта.</p></section>';
          return;
        }

        const isEdit = !!op;
        let lastAcc = null;
        try { lastAcc = localStorage.getItem('lastAccount'); } catch { /* не страшно */ }
        const startFrom = op?.account_id ?? fromId ?? (accounts.some((a) => a.id === lastAcc) ? lastAcc : accounts[0].id);
        const t = {
          fromId: startFrom,
          toId: op?.to_account_id ?? accounts.find((a) => a.id !== startFrom).id,
          amountStr: toInputStr(op?.amount),
          toAmountStr: toInputStr(op?.to_amount),
          feeStr: '',
          date: op?.op_date ?? todayIso(),
          comment: op?.comment ?? '',
        };
        const acc = (aid) => accounts.find((a) => a.id === aid);
        const sameCurrency = () => acc(t.fromId)?.currency === acc(t.toId)?.currency;

        function draw() {
          const from = acc(t.fromId);
          const to = acc(t.toId);
          const amount = parseAmount(t.amountStr);
          const toAmount = sameCurrency() ? amount : parseAmount(t.toAmountStr);
          const fee = parseAmount(t.feeStr);
          const info = rateInfo(from, to, amount, toAmount, refs?.latestRates);
          const options = (sel) => accounts.map((a) => `<option value="${a.id}"${a.id === sel ? ' selected' : ''}>${esc(a.name)} (${esc(a.currency)})</option>`).join('');
          const canSave = t.fromId !== t.toId && amount > 0 && toAmount > 0 && !Number.isNaN(fee) && fee >= 0;

          box.innerHTML = `
            ${topbar(isEdit ? 'Изменить перевод' : 'Перевод между счетами')}
            <div class="tr-label"><span>${esc(transferLabel(from, to))}</span></div>

            <section class="card tr-card">
              <div class="tr-head"><span class="muted-label">Откуда · списалось</span>
                <label class="acc-pick"><span>${esc(from.name)}</span>${svgIcon('chevron', 16)}<select name="from">${options(t.fromId)}</select></label></div>
              <label class="tr-amount"><span>${esc(curSym(from.currency) ?? from.currency)}</span>
                <input name="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(t.amountStr)}"></label>
            </section>
            <div class="tr-arrow">${svgIcon('chevron', 22)}</div>
            <section class="card tr-card">
              <div class="tr-head"><span class="muted-label">Куда · пришло</span>
                <label class="acc-pick"><span>${esc(to.name)}</span>${svgIcon('chevron', 16)}<select name="to">${options(t.toId)}</select></label></div>
              <label class="tr-amount tr-in"><span>${esc(curSym(to.currency) ?? to.currency)}</span>
                <input name="toAmount" inputmode="decimal" autocomplete="off" placeholder="0"
                  value="${esc(sameCurrency() ? t.amountStr : t.toAmountStr)}"${sameCurrency() ? ' disabled' : ''}></label>
              <p class="muted tr-hint">${sameCurrency() ? 'Валюта та же — сумма зачисления равна списанию' : 'Валюта другая — впишите, сколько пришло'}</p>
            </section>

            ${info ? `<section class="card tr-rate">
              <div class="tr-rate-row"><span class="muted-label">Курс получился</span><b>${esc(info.deal)}</b></div>
              ${info.market ? `<p class="${info.better ? 'inc' : 'bad'}">${esc(info.market)}</p>` : ''}
            </section>` : ''}

            <section class="card tr-fee">
              <div><div>Комиссия банка</div><div class="muted-label">запишется расходом «${esc(feeCat?.name ?? 'Комиссии')}»</div></div>
              ${isEdit
                ? '<span class="muted-label">правится отдельной строкой в ленте</span>'
                : `<label class="tr-fee-input"><span>${esc(curSym(from.currency) ?? from.currency)}</span><input name="fee" inputmode="decimal" autocomplete="off" placeholder="нет" value="${esc(t.feeStr)}"></label>`}
            </section>

            <div class="op-chips tr-meta">
              <label class="chip">${svgIcon('calendar', 18)}<span>${esc(t.date === todayIso() ? 'Сегодня' : t.date.split('-').reverse().join('.'))}</span>
                <input type="date" name="date" value="${t.date}" max="${todayIso()}" aria-label="Дата"></label>
            </div>
            <input class="op-comment" name="comment" maxlength="200" placeholder="Комментарий" autocomplete="off" value="${esc(t.comment)}">

            <p class="note">Не расход и не доход: деньги ушли с «${esc(from.name)}» и пришли на «${esc(to.name)}». Расход появится, когда вы их потратите.</p>
            <p class="form-error" id="tr-error"></p>
            <button type="button" class="btn-primary tr-save"${canSave ? '' : ' disabled'}>${isEdit ? 'Сохранить изменения' : 'Сохранить перевод'}</button>
            ${isEdit ? '<button type="button" class="btn-secondary tr-delete">Удалить перевод</button>' : ''}`;

          bindForm();
        }

        const error = (text) => { const el = box.querySelector('#tr-error'); if (el) el.textContent = text; };

        // Ввод сумм обновляет только курс и кнопку — поле ввода не перерисовывается, клавиатура не прячется
        function refreshLive() {
          const from = acc(t.fromId);
          const to = acc(t.toId);
          const amount = parseAmount(t.amountStr);
          const toAmount = sameCurrency() ? amount : parseAmount(t.toAmountStr);
          const fee = parseAmount(t.feeStr);
          if (sameCurrency()) box.querySelector('[name=toAmount]').value = t.amountStr;
          const info = rateInfo(from, to, amount, toAmount, refs?.latestRates);
          const rateEl = box.querySelector('.tr-rate');
          const rateHtml = info ? `<div class="tr-rate-row"><span class="muted-label">Курс получился</span><b>${esc(info.deal)}</b></div>
            ${info.market ? `<p class="${info.better ? 'inc' : 'bad'}">${esc(info.market)}</p>` : ''}` : '';
          if (rateEl && info) rateEl.innerHTML = rateHtml;
          else if (rateEl && !info) rateEl.remove();
          else if (!rateEl && info) box.querySelector('.tr-fee').insertAdjacentHTML('beforebegin', `<section class="card tr-rate">${rateHtml}</section>`);
          box.querySelector('.tr-save').disabled = !(t.fromId !== t.toId && amount > 0 && toAmount > 0 && !Number.isNaN(fee) && fee >= 0);
        }

        async function save() {
          const from = acc(t.fromId);
          const to = acc(t.toId);
          const amount = parseAmount(t.amountStr);
          const toAmount = sameCurrency() ? amount : parseAmount(t.toAmountStr);
          const fee = parseAmount(t.feeStr) || 0;
          if (t.fromId === t.toId) { error('Счета «откуда» и «куда» должны быть разными.'); return; }
          if (Number.isNaN(amount) || Number.isNaN(toAmount)) { error('Суммы — числа, копейки через запятую: 48 422,60.'); return; }

          const fields = {
            op_date: t.date,
            account_id: from.id,
            amount,
            currency: from.currency,
            to_account_id: to.id,
            to_amount: toAmount,
            comment: t.comment.trim() || null,
          };
          const button = box.querySelector('.tr-save');
          button.disabled = true;

          if (isEdit) {
            if (!navigator.onLine) { error('Нет сети. Изменять переводы можно только онлайн.'); button.disabled = false; return; }
            try { await updateOp(op.id, fields); } catch (e) { error(e.message); button.disabled = false; return; }
          } else {
            const transferId = crypto.randomUUID();
            await enqueue({ id: transferId, kind: 'transfer', ...fields });
            if (fee > 0 && feeCat) {
              await enqueue({
                id: crypto.randomUUID(), kind: 'expense', op_date: t.date, account_id: from.id,
                amount: fee, currency: from.currency, category_id: feeCat.id, parent_id: transferId, comment: null,
              });
            }
          }
          location.hash = back;
          ctx.dataChanged();
        }

        async function remove() {
          if (!navigator.onLine) { error('Нет сети. Удалять переводы можно только онлайн.'); return; }
          if (!confirm('Удалить перевод? Его комиссия, если была, удалится вместе с ним. Отменить это нельзя.')) return;
          try { await deleteOp(op.id); } catch (e) { error(e.message); return; }
          location.hash = back;
          ctx.dataChanged();
        }

        function bindForm() {
          box.querySelector('[name=from]').addEventListener('change', (e) => {
            t.fromId = e.target.value;
            if (t.toId === t.fromId) t.toId = accounts.find((a) => a.id !== t.fromId).id;
            draw();
          });
          box.querySelector('[name=to]').addEventListener('change', (e) => {
            t.toId = e.target.value;
            if (t.toId === t.fromId) t.fromId = accounts.find((a) => a.id !== t.toId).id;
            draw();
          });
          box.querySelector('[name=amount]').addEventListener('input', (e) => { t.amountStr = e.target.value; refreshLive(); });
          box.querySelector('[name=toAmount]').addEventListener('input', (e) => { t.toAmountStr = e.target.value; refreshLive(); });
          box.querySelector('[name=fee]')?.addEventListener('input', (e) => { t.feeStr = e.target.value; refreshLive(); });
          box.querySelector('[name=comment]').addEventListener('input', (e) => { t.comment = e.target.value; });
          box.querySelector('[name=date]').addEventListener('change', (e) => { if (e.target.value) t.date = e.target.value; draw(); });
          box.querySelector('.tr-save').addEventListener('click', save);
          box.querySelector('.tr-delete')?.addEventListener('click', remove);
        }

        draw();
      }
    },
  };
}
