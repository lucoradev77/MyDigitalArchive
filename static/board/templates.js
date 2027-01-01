// Built-in Board Templates & Sample SVG Evidence Graphics

function svgDataUrl(svgString) {
  return "data:image/svg+xml;utf8," + encodeURIComponent(svgString.trim());
}

const SAMPLE_IMG_SCENE = svgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
  </defs>
  <rect width="400" height="260" fill="url(#sky)"/>
  <circle cx="320" cy="52" r="22" fill="#e2e8f0" opacity="0.85"/>
  <rect x="0" y="185" width="400" height="75" fill="#090d16"/>
  <rect x="40" y="95" width="120" height="95" fill="#1e293b" stroke="#475569" stroke-width="2"/>
  <rect x="58" y="115" width="26" height="32" fill="#facc15" opacity="0.7"/>
  <rect x="108" y="115" width="26" height="32" fill="#334155"/>
  <rect x="200" y="120" width="140" height="68" fill="#111827" stroke="#475569" stroke-width="2"/>
  <line x1="0" y1="215" x2="400" y2="205" stroke="#facc15" stroke-width="4" stroke-dasharray="14 10"/>
  <text x="16" y="28" fill="#f87171" font-family="monospace" font-size="14" font-weight="bold">CAM #04 — ORE 23:42</text>
  <circle cx="135" cy="196" r="14" fill="none" stroke="#ef4444" stroke-width="2.5" stroke-dasharray="4 3"/>
</svg>
`);

const SAMPLE_IMG_SUSPECT = svgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320">
  <rect width="320" height="320" fill="#1e293b"/>
  <line x1="0" y1="60" x2="320" y2="60" stroke="#334155" stroke-width="1"/>
  <line x1="0" y1="120" x2="320" y2="120" stroke="#334155" stroke-width="1"/>
  <line x1="0" y1="180" x2="320" y2="180" stroke="#334155" stroke-width="1"/>
  <line x1="0" y1="240" x2="320" y2="240" stroke="#334155" stroke-width="1"/>
  <circle cx="160" cy="118" r="46" fill="#94a3b8"/>
  <path d="M75 290 C75 210, 245 210, 245 290 Z" fill="#64748b"/>
  <rect x="92" y="252" width="136" height="34" fill="#0f172a" stroke="#cbd5e1" stroke-width="1.5"/>
  <text x="160" y="274" fill="#f8fafc" font-family="monospace" font-size="14" text-anchor="middle">ID: M. VALLI</text>
</svg>
`);

const SAMPLE_IMG_BLUEPRINT = svgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 240">
  <rect width="380" height="240" fill="#0c2d48"/>
  <g stroke="#38bdf8" stroke-width="1" opacity="0.3">
    <line x1="0" y1="40" x2="380" y2="40"/><line x1="0" y1="80" x2="380" y2="80"/>
    <line x1="0" y1="120" x2="380" y2="120"/><line x1="0" y1="160" x2="380" y2="160"/>
    <line x1="60" y1="0" x2="60" y2="240"/><line x1="120" y1="0" x2="120" y2="240"/>
    <line x1="180" y1="0" x2="180" y2="240"/><line x1="240" y1="0" x2="240" y2="240"/>
    <line x1="300" y1="0" x2="300" y2="240"/>
  </g>
  <rect x="45" y="40" width="290" height="160" fill="none" stroke="#e0f2fe" stroke-width="2.5"/>
  <rect x="215" y="40" width="120" height="90" fill="rgba(56,189,248,0.12)" stroke="#e0f2fe" stroke-width="2"/>
  <circle cx="275" cy="85" r="18" fill="none" stroke="#facc15" stroke-width="2.5"/>
  <text x="275" y="89" fill="#facc15" font-family="monospace" font-size="11" text-anchor="middle">CAVEAU</text>
  <text x="60" y="185" fill="#7dd3fc" font-family="monospace" font-size="12">ACCESSO SECONDARIO ↗</text>
</svg>
`);

window.BOARD_TEMPLATES = [
  {
    id: "investigation",
    icon: "🕵️",
    title: "Caso Investigativo (Demo)",
    desc: "Bacheca completa in stile poliziesco con foto Polaroid, soggetti, prove, fili colorati e zone.",
    build() {
      return {
        title: "Caso: Il Furto al Caveau",
        mode: "investigation",
        theme: "corkboard",
        zones: [
          { id: "z1", x: -460, y: -290, w: 360, h: 420, title: "Sospettati & Attori", color: "rgba(230, 57, 70, 0.12)" },
          { id: "z2", x: -50, y: -290, w: 500, h: 460, title: "Scena & Prove Materiali", color: "rgba(58, 134, 255, 0.12)" },
          { id: "z3", x: 480, y: -290, w: 340, h: 420, title: "Ipotesi & Movente", color: "rgba(255, 190, 11, 0.12)" }
        ],
        nodes: [
          {
            id: "n1", type: "photo", x: -430, y: -240, w: 220, h: 270,
            title: "Marco Valli",
            text: "Ex responsabile sicurezza. Licenziato 3 mesi fa. Conosce i codici di emergenza.",
            image: SAMPLE_IMG_SUSPECT,
            pinColor: "#e63946",
            stamp: "suspect",
            tags: ["sicurezza", "ex-dipendente"],
            link: ""
          },
          {
            id: "n2", type: "photo", x: -20, y: -240, w: 260, h: 230,
            title: "Ripresa Telecamera #04",
            text: "Sagoma non identificata entra dal vicolo est alle 23:42. Nessun allarme scattato.",
            image: SAMPLE_IMG_SCENE,
            pinColor: "#3a86ff",
            stamp: "verified",
            tags: ["video", "23:42"],
            link: ""
          },
          {
            id: "n3", type: "photo", x: 205, y: 15, w: 225, h: 210,
            title: "Planimetria Caveau",
            text: "L'accesso secondario bypassa i sensori volumetrici se disattivato da console.",
            image: SAMPLE_IMG_BLUEPRINT,
            pinColor: "#3a86ff",
            stamp: "verified",
            tags: ["struttura", "sensori"],
            link: ""
          },
          {
            id: "n4", type: "note", x: -380, y: 60, w: 210, h: 145,
            title: "Alibi da verificare",
            text: "Valli dichiara di essere stato a cena fuori fino alle 00:30. Nessuno scontrino trovato.",
            color: "#fef08a",
            pinColor: "#ffbe0b",
            stamp: "hypothesis",
            tags: ["alibi"],
            link: ""
          },
          {
            id: "n5", type: "evidence", x: -30, y: 20, w: 210, h: 135,
            title: "Badge Clonato",
            text: "Log accesso #8841 registrato alle 23:40.",
            pinColor: "#2ec4b6",
            stamp: "verified",
            tags: ["log", "badge"],
            link: ""
          },
          {
            id: "n6", type: "cause", x: 510, y: -220, w: 260, h: 155,
            title: "Chi ha disattivato i sensori?",
            text: "Serve accesso fisico alla console interna almeno 10 minuti prima del colpo.",
            pinColor: "#e63946",
            stamp: "rootcause",
            tags: ["complice", "interno"],
            link: ""
          },
          {
            id: "n7", type: "solution", x: 510, y: -20, w: 260, h: 155,
            title: "Prossimo Passo Operativo",
            text: "1. Incrociare celle telefoniche 23:20-23:55\n2. Verificare chi aveva turno serale\n3. Controllare telecamere vicolo",
            pinColor: "#2ec4b6",
            stamp: "",
            tags: ["azione"],
            link: ""
          }
        ],
        edges: [
          { id: "e1", from: "n1", to: "n4", color: "#ffbe0b", style: "dashed", curve: "catenary", arrow: false, label: "alibi debole" },
          { id: "e2", from: "n1", to: "n5", color: "#e63946", style: "solid", curve: "catenary", arrow: true, label: "sospetto clone" },
          { id: "e3", from: "n5", to: "n2", color: "#3a86ff", style: "solid", curve: "catenary", arrow: true, label: "2 minuti prima" },
          { id: "e4", from: "n2", to: "n3", color: "#3a86ff", style: "solid", curve: "catenary", arrow: false, label: "percorso usato" },
          { id: "e5", from: "n3", to: "n6", color: "#e63946", style: "solid", curve: "catenary", arrow: true, label: "richiede complice" },
          { id: "e6", from: "n6", to: "n7", color: "#2ec4b6", style: "solid", curve: "catenary", arrow: true, label: "verifica" }
        ]
      };
    }
  },
  {
    id: "mindmap",
    icon: "🎯",
    title: "Espansione Idea dal Centro",
    desc: "Parti da un'idea centrale e dirama correlazioni, metodo, risorse e rischi in stile Mind Map.",
    build() {
      return {
        title: "Espansione Idea Strategica",
        mode: "mindmap",
        theme: "midnight",
        zones: [],
        nodes: [
          {
            id: "c0", type: "core", x: -130, y: -70, w: 260, h: 140,
            title: "IDEA CENTRALE",
            text: "Descrivi qui il cuore del progetto o concetto da espandere.",
            pinColor: "#3a86ff",
            stamp: "",
            tags: ["core"],
            link: ""
          },
          {
            id: "c1", type: "evidence", x: -460, y: -220, w: 230, h: 130,
            title: "1. Perché / Valore",
            text: "Quale bisogno risolve? Chi ne beneficia davvero?",
            pinColor: "#2ec4b6",
            stamp: "",
            tags: ["valore"],
            link: ""
          },
          {
            id: "c2", type: "note", x: 240, y: -220, w: 230, h: 130,
            title: "2. Come / Metodo",
            text: "Fasi operative, strumenti e architettura della soluzione.",
            color: "#bae6fd",
            pinColor: "#3a86ff",
            stamp: "",
            tags: ["metodo"],
            link: ""
          },
          {
            id: "c3", type: "cause", x: -460, y: 110, w: 230, h: 130,
            title: "3. Rischi & Ostacoli",
            text: "Cosa può bloccare l'idea? Quali dipendenze critiche esistono?",
            pinColor: "#e63946",
            stamp: "",
            tags: ["rischi"],
            link: ""
          },
          {
            id: "c4", type: "solution", x: 240, y: 110, w: 230, h: 130,
            title: "4. Prime Azioni Concrete",
            text: "Esperimento minimo per validare l'idea in 48 ore.",
            pinColor: "#2ec4b6",
            stamp: "",
            tags: ["azioni"],
            link: ""
          }
        ],
        edges: [
          { id: "me1", from: "c0", to: "c1", color: "#2ec4b6", style: "solid", curve: "bezier", arrow: true, label: "scopo" },
          { id: "me2", from: "c0", to: "c2", color: "#3a86ff", style: "solid", curve: "bezier", arrow: true, label: "esecuzione" },
          { id: "me3", from: "c0", to: "c3", color: "#e63946", style: "dashed", curve: "bezier", arrow: true, label: "attenzione" },
          { id: "me4", from: "c0", to: "c4", color: "#ffbe0b", style: "solid", curve: "bezier", arrow: true, label: "next step" }
        ]
      };
    }
  },
  {
    id: "rootcause",
    icon: "⚡",
    title: "Analisi Cause & Soluzione",
    desc: "Metodo grafico per intercettare le cause radice di un problema e progettare un nuovo approccio.",
    build() {
      return {
        title: "Risoluzione Problema",
        mode: "rootcause",
        theme: "studio",
        zones: [
          { id: "rz1", x: -480, y: -230, w: 310, h: 420, title: "Cause & Fattori", color: "rgba(239, 68, 68, 0.08)" },
          { id: "rz2", x: 200, y: -230, w: 320, h: 420, title: "Nuovo Approccio & Azioni", color: "rgba(34, 197, 94, 0.08)" }
        ],
        nodes: [
          {
            id: "r0", type: "core", x: -120, y: -60, w: 240, h: 130,
            title: "PROBLEMA DA RISOLVERE",
            text: "Sintomo principale osservato e impatto attuale.",
            pinColor: "#e63946",
            stamp: "",
            tags: ["problema"],
            link: ""
          },
          {
            id: "r1", type: "cause", x: -450, y: -170, w: 240, h: 120,
            title: "Causa Diretta A",
            text: "Primo fattore scatenante osservato.",
            pinColor: "#e63946",
            stamp: "",
            tags: ["causa"],
            link: ""
          },
          {
            id: "r2", type: "cause", x: -450, y: 20, w: 240, h: 120,
            title: "Causa Radice B",
            text: "Perché succede davvero? (5 Perché)",
            pinColor: "#ffbe0b",
            stamp: "rootcause",
            tags: ["root-cause"],
            link: ""
          },
          {
            id: "r3", type: "solution", x: 230, y: -170, w: 250, h: 125,
            title: "Nuovo Approccio",
            text: "Cambio di paradigma che elimina la causa radice alla fonte.",
            pinColor: "#2ec4b6",
            stamp: "",
            tags: ["strategia"],
            link: ""
          },
          {
            id: "r4", type: "solution", x: 230, y: 20, w: 250, h: 125,
            title: "Piano d'Azione",
            text: "Passi concreti, metriche di verifica e scadenze.",
            pinColor: "#3a86ff",
            stamp: "",
            tags: ["esecuzione"],
            link: ""
          }
        ],
        edges: [
          { id: "re1", from: "r1", to: "r0", color: "#e63946", style: "solid", curve: "bezier", arrow: true, label: "genera" },
          { id: "re2", from: "r2", to: "r1", color: "#ffbe0b", style: "solid", curve: "bezier", arrow: true, label: "alimenta" },
          { id: "re3", from: "r0", to: "r3", color: "#3a86ff", style: "dashed", curve: "bezier", arrow: true, label: "ripensa" },
          { id: "re4", from: "r3", to: "r4", color: "#2ec4b6", style: "solid", curve: "bezier", arrow: true, label: "attua" }
        ]
      };
    }
  },
  {
    id: "blank",
    icon: "✨",
    title: "Lavagna Vuota",
    desc: "Inizia da zero con un canvas infinito completamente libero.",
    build() {
      return {
        title: "Nuova Lavagna",
        mode: "custom",
        theme: "corkboard",
        zones: [],
        nodes: [],
        edges: []
      };
    }
  }
];
