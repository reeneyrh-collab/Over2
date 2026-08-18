/* ============================================================
   Over 2 Signal Assistant — Deriv API client + strategy engine
   App ID: 344Z0JPvghXAHX7tJWkff
   ============================================================ */

const APP_ID = "344Z0JPvghXAHX7tJWkff";
const DEFAULT_SYMBOL = "1HZ100V";
const WINDOW_SIZE = 1000;
const CONTRACT_TYPE = "DIGITOVER";
const BARRIER = "2";

// Available markets (Deriv symbols)
const MARKETS = {
  "1HZ10V":  "Volatility 10 (1s)",
  "1HZ25V":  "Volatility 25 (1s)",
  "1HZ50V":  "Volatility 50 (1s)",
  "1HZ75V":  "Volatility 75 (1s)",
  "1HZ100V": "Volatility 100 (1s)",
  "R_10":    "Volatility 10 Index",
  "R_25":    "Volatility 25 Index",
  "R_50":    "Volatility 50 Index",
  "R_75":    "Volatility 75 Index",
  "R_100":   "Volatility 100 Index",
  "JD10":    "Jump 10 Index",
  "JD25":    "Jump 25 Index",
  "JD50":    "Jump 50 Index",
  "JD75":    "Jump 75 Index",
  "JD100":   "Jump 100 Index"
};

let ws = null;
let apiToken = null;
let currentSymbol = DEFAULT_SYMBOL;
let tickBuffer = [];
let digitCounts = new Array(10).fill(0);
let currentDigit = null;
let prevDigit = null;
let reqId = 1;
let openContractId = null;
let autoExecute = false;
let sessionWins = 0, sessionLosses = 0, sessionPnl = 0;
let isConnected = false;
let reconnectTimer = null;
let activeTickSub = null;

const $ = (id) => document.getElementById(id);

// build digit tiles
const digitRow = $("digitRow");
for (let i = 0; i <= 9; i++) {
  const el = document.createElement("div");
  el.className = "digit";
  el.id = "digit-" + i;
  el.innerHTML = `<div class="n">${i}</div><div class="p" id="pct-${i}">–</div>`;
  digitRow.appendChild(el);
}

// build market dropdown
const marketSelect = $("marketSelect");
Object.entries(MARKETS).forEach(([sym, name]) => {
  const opt = document.createElement("option");
  opt.value = sym;
  opt.textContent = name;
  if (sym === DEFAULT_SYMBOL) opt.selected = true;
  marketSelect.appendChild(opt);
});

// ---------- Connection ----------
$("connectBtn").addEventListener("click", () => {
  const token = $("tokenInput").value.trim();
  if (!token) { alert("Paste your Deriv API token first."); return; }
  apiToken = token;
  connect();
});

$("disconnectBtn").addEventListener("click", () => {
  if (ws) { ws.close(); ws = null; }
  clearReconnect();
});

$("autoToggle").addEventListener("click", () => {
  autoExecute = !autoExecute;
  $("autoToggle").classList.toggle("on", autoExecute);
  $("autoToggle").setAttribute("aria-checked", autoExecute);
  vibrate(20);
});

marketSelect.addEventListener("change", () => {
  if (!isConnected) return;
  const newSym = marketSelect.value;
  if (newSym === currentSymbol) return;
  // unsubscribe old, subscribe new
  if (activeTickSub) {
    send({ forget: activeTickSub });
  }
  currentSymbol = newSym;
  tickBuffer = [];
  digitCounts = new Array(10).fill(0);
  currentDigit = null;
  prevDigit = null;
  renderDigits();
  evaluateSignal();
  logEvent(`Switched to ${MARKETS[currentSymbol]}`);
  send({ ticks_history: currentSymbol, count: WINDOW_SIZE, end: "latest", style: "ticks" });
});

function vibrate(ms = 15) {
  if (navigator.vibrate) navigator.vibrate(ms);
}

function clearReconnect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
}

function connect() {
  clearReconnect();
  setStatus("connecting", "Connecting…");
  ws = new WebSocket(`wss://ws.derivws.com/websockets/v3?app_id=${APP_ID}`);

  ws.onopen = () => {
    send({ authorize: apiToken });
  };

  ws.onmessage = (msg) => {
    const data = JSON.parse(msg.data);
    handleMessage(data);
  };

  ws.onclose = () => {
    isConnected = false;
    activeTickSub = null;
    setStatus("offline", "Disconnected");
    showScreen("connect");
    if (apiToken && !reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        if (apiToken && !isConnected) connect();
      }, 3000);
    }
  };

  ws.onerror = (e) => {
    console.error("WS error", e);
    setStatus("error", "Connection error");
  };
}

function send(obj) {
  const id = reqId++;
  obj.req_id = id;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
  return id;
}

function handleMessage(data) {
  if (data.error) {
    console.error(data.error);
    if (data.msg_type === "authorize") {
      setStatus("error", "Auth failed: " + data.error.message);
      apiToken = null;
    }
    return;
  }

  switch (data.msg_type) {
    case "authorize":
      isConnected = true;
      clearReconnect();
      const loginId = data.authorize?.loginid || "";
      setStatus("online", "Connected — " + loginId);
      showScreen("dashboard");
      send({ ticks_history: currentSymbol, count: WINDOW_SIZE, end: "latest", style: "ticks" });
      break;

    case "history":
      seedHistory(data.history);
      activeTickSub = send({ ticks: currentSymbol, subscribe: 1 });
      break;

    case "tick":
      if (data.tick?.symbol === currentSymbol) onTick(data.tick.quote);
      break;

    case "buy":
      onBuyConfirmed(data.buy);
      break;

    case "proposal_open_contract":
      onContractUpdate(data.proposal_open_contract);
      break;
  }
}

function setStatus(state, text) {
  const dot = $("statusDot");
  const txt = $("statusText");
  dot.className = "dot " + state;
  txt.textContent = text;
}

function showScreen(name) {
  document.querySelectorAll(".screen").forEach(s => s.classList.add("hidden"));
  $("screen-" + name).classList.remove("hidden");
}

// ---------- Digit tracking ----------
function lastDigitOf(price) {
  const s = price.toString();
  const dec = s.includes(".") ? s.split(".")[1] : "";
  const padded = (dec + "00000").slice(0, 5);
  return parseInt(padded.slice(-1), 10);
}

function seedHistory(history) {
  tickBuffer = history.prices.map(lastDigitOf).slice(-WINDOW_SIZE);
  digitCounts = new Array(10).fill(0);
  tickBuffer.forEach(d => digitCounts[d]++);
  currentDigit = tickBuffer[tickBuffer.length - 1];
  prevDigit = tickBuffer[tickBuffer.length - 2] ?? null;
  renderDigits();
  evaluateSignal();
}

function onTick(price) {
  const d = lastDigitOf(price);
  prevDigit = currentDigit;
  currentDigit = d;

  tickBuffer.push(d);
  digitCounts[d]++;
  if (tickBuffer.length > WINDOW_SIZE) {
    const removed = tickBuffer.shift();
    digitCounts[removed]--;
  }

  renderDigits();
  evaluateSignal();
}

function pct(d) {
  return tickBuffer.length ? (digitCounts[d] / tickBuffer.length) * 100 : 0;
}

function getGreenRedDigits() {
  if (!tickBuffer.length) return { green: null, red: null };
  let green = 0, red = 0;
  for (let i = 1; i <= 9; i++) {
    if (pct(i) > pct(green)) green = i;
    if (pct(i) < pct(red)) red = i;
  }
  return { green, red };
}

function renderDigits() {
  const { green, red } = getGreenRedDigits();
  for (let i = 0; i <= 9; i++) {
    const p = pct(i);
    $("pct-" + i).textContent = p.toFixed(1) + "%";
    const el = $("digit-" + i);
    el.classList.toggle("weak", (i === 0 || i === 1) && p < 10);
    el.classList.toggle("current", i === currentDigit);
    el.classList.toggle("target", i === 2);
    el.classList.toggle("green-circle", i === green);
    el.classList.toggle("red-circle", i === red);
  }
}

// ---------- Strategy engine ----------
function getDistanceOK() {
  const { green } = getGreenRedDigits();
  if (green === null) return { ok: false, avoid: false, green: null };
  const dist = Math.abs(green - 2);
  return { ok: dist >= 2, avoid: dist === 1, green };
}

function evaluateSignal() {
  const d0ok = pct(0) < 10;
  const d1ok = pct(1) < 10;
  const distInfo = getDistanceOK();
  const trigger = currentDigit === 1;
  const avoidZero = currentDigit === 0;

  setCheck("d0", d0ok);
  setCheck("d1", d1ok);
  setCheck("dist", distInfo.ok && !distInfo.avoid);
  setCheck("trig", trigger);

  const ready = d0ok && d1ok && distInfo.ok && !distInfo.avoid && trigger && !avoidZero;

  const banner = $("signalBanner");
  const btn = $("tradeBtn");
  const txt = $("signalText");

  banner.classList.toggle("ready", ready);
  btn.disabled = !ready || !isConnected || openContractId;

  if (ready) {
    txt.textContent = "Signal: Over 2 conditions met";
    if (autoExecute && !openContractId) {
      vibrate([30, 50, 30]);
      placeTrade();
    } else if (!openContractId) {
      vibrate(40);
    }
  } else if (avoidZero) {
    txt.textContent = "Digit at 0 — wait, do not enter";
  } else if (distInfo.avoid) {
    txt.textContent = `Avoid — highest-% digit (${distInfo.green}) only 1 away from 2`;
  } else {
    txt.textContent = "Waiting for setup";
  }
}

function setCheck(key, pass) {
  const el = document.querySelector(`.check[data-k="${key}"]`);
  if (!el) return;
  el.classList.toggle("pass", pass);
  el.classList.toggle("fail", !pass);
  el.querySelector(".mark").textContent = pass ? "✓" : "✕";
}

// ---------- Trading ----------
$("tradeBtn").addEventListener("click", () => placeTrade());

function placeTrade() {
  if (openContractId || !isConnected) return;
  const stake = parseFloat($("stakeInput").value);
  const duration = parseInt($("durationInput").value, 10);
  if (!stake || stake <= 0) { alert("Enter a valid stake."); return; }

  send({
    buy: 1,
    price: stake,
    parameters: {
      amount: stake,
      basis: "stake",
      contract_type: CONTRACT_TYPE,
      currency: "USD",
      duration: duration,
      duration_unit: "t",
      symbol: currentSymbol,
      barrier: BARRIER
    }
  });
  btnLoading(true);
}

function btnLoading(loading) {
  const btn = $("tradeBtn");
  btn.disabled = loading || openContractId;
  btn.classList.toggle("loading", loading);
}

function onBuyConfirmed(buy) {
  openContractId = buy.contract_id;
  btnLoading(false);
  send({ proposal_open_contract: 1, contract_id: openContractId, subscribe: 1 });
  logEvent(`Trade placed · $${buy.buy_price} · Over 2 · ${MARKETS[currentSymbol]}`);
  vibrate([20, 40, 20]);
}

function onContractUpdate(contract) {
  if (!contract.is_sold) return;
  const profit = parseFloat(contract.profit);
  sessionPnl += profit;
  if (profit >= 0) sessionWins++; else sessionLosses++;
  updateStats();
  logTrade(profit);
  openContractId = null;
  btnLoading(false);
  evaluateSignal();
}

function updateStats() {
  $("statWins").textContent = sessionWins;
  $("statLosses").textContent = sessionLosses;
  const pnlEl = $("statPnl");
  pnlEl.textContent = (sessionPnl >= 0 ? "$" : "-$") + Math.abs(sessionPnl).toFixed(2);
  pnlEl.style.color = sessionPnl >= 0 ? "var(--good)" : "var(--bad)";
}

function logTrade(profit) {
  const time = new Date().toLocaleTimeString();
  const win = profit >= 0;
  logEvent(`${time} · Over 2 · ${win ? "+" : ""}${profit.toFixed(2)}`, win ? "win" : "loss");
}

function logEvent(text, cls = "") {
  const row = document.createElement("div");
  row.className = "log-row" + (cls ? " " + cls : "");
  row.textContent = text;
  $("logList").prepend(row);
  while ($("logList").children.length > 50) {
    $("logList").lastElementChild.remove();
  }
}

// ---------- Service Worker ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
