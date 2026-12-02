// Bot de SIMULACIÓN (papel). No usa dinero real ni claves de ninguna cuenta.
// Corre en GitHub Actions cada 15 min. Datos: Coinbase (público, sin clave).
import fs from 'node:fs';

const STATE = 'bot/state.json';
const REPORT = 'bot/report.md';
const load = () => {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); }
  catch { return { bal: 100, start: 100, pos: null, trades: [], lastBar: 0, cool: 0 }; }
};

async function candles(gran, pages = 1) {
  // Coinbase: máximo 300 velas por petición. Se pagina hacia atrás.
  let out = [], end = Date.now();
  const step = gran * 1000 * 300;
  for (let k = 0; k < pages; k++) {
    const start = end - step;
    const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=${gran}` +
      `&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'btc-sim-bot' } });
    if (!r.ok) throw new Error('Coinbase respondió ' + r.status);
    const a = await r.json();
    out = out.concat(a);
    end = start;
  }
  const seen = new Map();
  for (const x of out) seen.set(x[0], x);
  return [...seen.values()].sort((a, b) => a[0] - b[0])
    .map(x => ({ t: x[0] * 1000, l: +x[1], h: +x[2], o: +x[3], c: +x[4], v: +x[5] }));
}

// Coinbase no tiene velas de 4h: se agrupan 4 velas de 1h.
function to4h(c1) {
  const out = [];
  for (let i = 0; i + 4 <= c1.length; i += 4) {
    const g = c1.slice(i, i + 4);
    out.push({ t: g[0].t, o: g[0].o, h: Math.max(...g.map(x => x.h)),
               l: Math.min(...g.map(x => x.l)), c: g[3].c, v: g.reduce((s, x) => s + x.v, 0) });
  }
  return out;
}

function ema(a, p) {
  const o = Array(a.length).fill(NaN), k = 2 / (p + 1);
  let s = 0, c = 0, prev = NaN;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (isNaN(x)) continue;
    if (isNaN(prev)) { c++; s += x; if (c === p) { prev = s / p; o[i] = prev; } }
    else { prev = x * k + prev * (1 - k); o[i] = prev; }
  }
  return o;
}

function rsi(c, p = 14) {
  const o = Array(c.length).fill(NaN);
  let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], gain = Math.max(d, 0), loss = Math.max(-d, 0);
    if (i <= p) { g += gain; l += loss; if (i === p) { g /= p; l /= p; o[i] = 100 - 100 / (1 + (l === 0 ? 1e9 : g / l)); } }
    else { g = (g * (p - 1) + gain) / p; l = (l * (p - 1) + loss) / p; o[i] = 100 - 100 / (1 + (l === 0 ? 1e9 : g / l)); }
  }
  return o;
}

function adx(h, l, c, p = 14) {
  const n = c.length;
  const pdi = Array(n).fill(NaN), mdi = Array(n).fill(NaN), A = Array(n).fill(NaN), dx = Array(n).fill(NaN);
  const tr = [0], pm = [0], mm = [0];
  for (let i = 1; i < n; i++) {
    const up = h[i] - h[i - 1], dn = l[i - 1] - l[i];
    pm.push(up > dn && up > 0 ? up : 0);
    mm.push(dn > up && dn > 0 ? dn : 0);
    tr.push(Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
  }
  let sT = 0, sP = 0, sM = 0;
  for (let i = 1; i < n; i++) {
    if (i <= p) { sT += tr[i]; sP += pm[i]; sM += mm[i]; }
    else { sT = sT - sT / p + tr[i]; sP = sP - sP / p + pm[i]; sM = sM - sM / p + mm[i]; }
    if (i >= p) {
      const pi = sT ? 100 * sP / sT : 0, mi = sT ? 100 * sM / sT : 0;
      pdi[i] = pi; mdi[i] = mi;
      dx[i] = (pi + mi) ? 100 * Math.abs(pi - mi) / (pi + mi) : 0;
    }
  }
  for (let i = 2 * p - 1; i < n; i++) {
    if (i === 2 * p - 1) { let t = 0; for (let j = p; j <= i; j++) t += dx[j]; A[i] = t / p; }
    else A[i] = (A[i - 1] * (p - 1) + dx[i]) / p;
  }
  return { adx: A, pdi, mdi };
}

const fmt = x => Number(x).toFixed(2);

async function main() {
  const st = load();
  const [c15, c1h] = await Promise.all([candles(900, 1), candles(3600, 3)]);
  const c4 = to4h(c1h);
  const i = c15.length - 2;      // última vela 15m cerrada
  const j = c4.length - 2;       // última vela 4h cerrada
  const bar = c15[i];

  // Tendencia 4h
  const e200 = ema(c4.map(x => x.c), 200);
  const A4 = adx(c4.map(x => x.h), c4.map(x => x.l), c4.map(x => x.c));
  const trend = (c4[j].c > e200[j] && A4.adx[j] > 20 && A4.pdi[j] > A4.mdi[j]) ? 1
              : (c4[j].c < e200[j] && A4.adx[j] > 20 && A4.mdi[j] > A4.pdi[j]) ? -1 : 0;

  const r = rsi(c15.map(x => x.c));
  const events = [];

  // 1) Gestionar posición abierta
  if (st.pos && bar.t > st.pos.openT) {
    const p = st.pos;
    let exit = null, why = '';
    if (p.side === 1) {
      if (bar.l <= p.sl) { exit = p.sl; why = 'Stop-loss'; }
      else if (bar.h >= p.tp) { exit = p.tp; why = 'Take-profit'; }
    } else {
      if (bar.h >= p.sl) { exit = p.sl; why = 'Stop-loss'; }
      else if (bar.l <= p.tp) { exit = p.tp; why = 'Take-profit'; }
    }
    if (exit !== null) {
      const pnl = p.notional * (exit - p.entry) / p.entry * p.side;
      st.bal += pnl; st.cool = 4; st.pos = null;
      const t = { tipo: 'CIERRE', lado: p.side > 0 ? 'LARGO' : 'CORTO', precio: exit, pnl, motivo: why, t: bar.t, bal: st.bal };
      st.trades.unshift(t); events.push(t);
    }
  }

  // 2) Entrada (solo si no hay posición, no hay pausa, y es una vela nueva)
  if (bar.t !== st.lastBar) {
    st.lastBar = bar.t;
    if (st.cool > 0) st.cool--;
    else if (!st.pos && trend !== 0 && i > 210) {
      let side = 0, razon = [];
      if (trend === 1 && r[i - 1] < 35 && r[i] > r[i - 1]) {
        side = 1; razon = ['4h alcista (precio sobre EMA200, ADX>20)', 'RSI 15m sobreventa girando arriba'];
      }
      if (trend === -1 && r[i - 1] > 65 && r[i] < r[i - 1]) {
        side = -1; razon = ['4h bajista (precio bajo EMA200, ADX>20)', 'RSI 15m sobrecompra girando abajo'];
      }
      if (side) {
        const px = bar.c;
        st.pos = { side, entry: px, sl: px * (1 - side * 0.01), tp: px * (1 + side * 0.02),
                   notional: st.bal, openT: bar.t, razon };
        const t = { tipo: 'ENTRADA', lado: side > 0 ? 'LARGO' : 'CORTO', precio: px, pnl: null, motivo: razon.join(' · '), t: bar.t, bal: st.bal };
        st.trades.unshift(t); events.push(t);
      }
    }
  }

  st.trades = st.trades.slice(0, 200);
  fs.writeFileSync(STATE, JSON.stringify(st, null, 2));

  const closed = st.trades.filter(t => t.tipo === 'CIERRE');
  const wins = closed.filter(t => t.pnl > 0).length;
  const acierto = closed.length ? (wins / closed.length * 100).toFixed(0) : '0';
  const lines = [
    '# Bot de simulación (papel)',
    '',
    `Actualizado: ${new Date().toISOString()} · Precio BTC-USD: $${fmt(bar.c)}`,
    `Tendencia 4h: ${trend === 1 ? 'alcista' : trend === -1 ? 'bajista' : 'sin señal'}`,
    `Saldo simulado: $${fmt(st.bal)} (inicio $${fmt(st.start)}) · Resultado: ${fmt(st.bal - st.start)} USD`,
    `Operaciones cerradas: ${closed.length} · Acierto: ${acierto}%`,
    `Posición: ${st.pos ? (st.pos.side > 0 ? 'LARGO' : 'CORTO') + ' desde $' + fmt(st.pos.entry) : 'ninguna'}`,
    '',
    '## Últimas operaciones',
    '| Hora UTC | Tipo | Lado | Precio | PnL | Motivo |',
    '|---|---|---|---|---|---|',
    ...st.trades.slice(0, 20).map(t => `| ${new Date(t.t).toISOString().slice(0, 16)} | ${t.tipo} | ${t.lado} | ${fmt(t.precio)} | ${t.pnl == null ? '' : fmt(t.pnl)} | ${t.motivo} |`),
  ];
  fs.writeFileSync(REPORT, lines.join('\n') + '\n');
  console.log(lines.slice(0, 7).join('\n'));
  if (events.length) console.log('Eventos nuevos:', JSON.stringify(events));
}

main().catch(e => { console.error('Error del bot:', e.message); process.exit(1); });
