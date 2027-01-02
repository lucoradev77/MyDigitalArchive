(() => {
  const $ = id => document.getElementById(id);
  const clock = $("shelfTimerClock");
  const dialog = $("shelfTimerDialog");
  if (!clock || !dialog) return;
  let deadline = 0, remaining = 0, ringing = false;
  let audioContext, ringInterval;
  const voices = new Set();
  function format(seconds) {
    const n = Math.max(0, Math.ceil(seconds));
    return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  }
  function draw() {
    const value = format(deadline ? (deadline - Date.now()) / 1000 : remaining);
    $("shelfClockTime").textContent = new Date().toLocaleTimeString("it-IT", {
      hour: "2-digit", minute: "2-digit", hour12: false
    });
    $("shelfTimerReadout").textContent = value;
    $("shelfTimerReadout").hidden = !deadline && !remaining && !ringing;
    $("shelfTimerDisplay").textContent = value;
    clock.classList.toggle("timer-running", Boolean(deadline));
    clock.classList.toggle("timer-ringing", ringing);
    $("pauseShelfTimer").disabled = !deadline;
    $("stopShelfTimer").disabled = !deadline && !remaining && !ringing;
  }
  function unlockAudio() {
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      if (!audioContext) audioContext = new Audio();
      if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
    } catch {}
  }
  function beep() {
    if (!audioContext || audioContext.state !== "running") return;
    const start = audioContext.currentTime;
    [880, 660, 880].forEach((frequency, index) => {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const at = start + index * 0.22;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.13, at + 0.025);
      gain.gain.linearRampToValueAtTime(0, at + 0.18);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      voices.add(oscillator);
      oscillator.onended = () => { voices.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(at);
      oscillator.stop(at + 0.19);
    });
  }
  function silence() {
    ringing = false;
    clearInterval(ringInterval);
    voices.forEach(voice => { try { voice.stop(); } catch {} });
    voices.clear();
  }
  function finish() {
    deadline = 0;
    remaining = 0;
    ringing = true;
    $("shelfTimerStatus").textContent = "Tempo scaduto. Premi Ferma o il timer per silenziare.";
    beep();
    ringInterval = setInterval(beep, 1800);
    draw();
  }
  function tick() {
    if (deadline && Date.now() >= deadline) finish();
    else draw();
  }
  clock.addEventListener("click", event => {
    event.stopPropagation();
    if (ringing) {
      silence();
      $("shelfTimerStatus").textContent = "Avviso silenziato.";
      draw();
      return;
    }
    dialog.showModal();
  });
  $("shelfTimerForm").addEventListener("submit", event => {
    event.preventDefault();
    const seconds = Number($("shelfTimerMinutes").value) * 60 + Number($("shelfTimerSeconds").value);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      $("shelfTimerStatus").textContent = "Inserisci una durata maggiore di zero.";
      return;
    }
    unlockAudio();
    silence();
    remaining = seconds;
    deadline = Date.now() + seconds * 1000;
    $("shelfTimerStatus").textContent = "Timer in corso.";
    draw();
  });
  $("pauseShelfTimer").onclick = () => {
    if (!deadline) return;
    remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    deadline = 0;
    $("shelfTimerMinutes").value = Math.floor(remaining / 60);
    $("shelfTimerSeconds").value = remaining % 60;
    $("shelfTimerStatus").textContent = "Timer in pausa. Premi Avvia per riprendere.";
    draw();
  };
  $("stopShelfTimer").onclick = () => {
    deadline = 0;
    remaining = 0;
    silence();
    $("shelfTimerStatus").textContent = "Timer fermato.";
    draw();
  };
  $("closeShelfTimer").onclick = () => dialog.close();
  document.addEventListener("visibilitychange", tick);
  setInterval(tick, 250);
  draw();
})();
