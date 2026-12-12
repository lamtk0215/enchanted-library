export const OWL_STATES = ['idle', 'thinking', 'flying', 'delivering', 'happy', 'sleeping'];

export function createOwlSvgMarkup() {
  return `
    <svg class="owl-svg" viewBox="0 0 200 200" role="img" aria-label="Mechanical Owl Librarian">
      <defs>
        <linearGradient id="owlBrass" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#E6C567"/>
          <stop offset="55%" stop-color="#C59B27"/>
          <stop offset="100%" stop-color="#8C6B16"/>
        </linearGradient>
        <linearGradient id="owlBronze" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#5B3F2B"/>
          <stop offset="100%" stop-color="#2D1D14"/>
        </linearGradient>
        <radialGradient id="heartGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#FFE082"/>
          <stop offset="55%" stop-color="#FFA726"/>
          <stop offset="100%" stop-color="#C59B27"/>
        </radialGradient>
      </defs>

      <!-- Antique Wooden Perch -->
      <rect x="28" y="168" width="144" height="12" rx="6" fill="#4A3426" stroke="#8C6B16" stroke-width="2"/>
      <circle cx="36" cy="174" r="4" fill="#C59B27"/>
      <circle cx="164" cy="174" r="4" fill="#C59B27"/>

      <g class="owl-body-group">
        <!-- Mechanical Wings -->
        <path class="owl-wing-left" d="M58 92 C32 104, 30 138, 54 152 C62 140, 64 114, 62 92 Z" fill="url(#owlBronze)" stroke="url(#owlBrass)" stroke-width="3"/>
        <path class="owl-wing-right" d="M142 92 C168 104, 170 138, 146 152 C138 140, 136 114, 138 92 Z" fill="url(#owlBronze)" stroke="url(#owlBrass)" stroke-width="3"/>

        <!-- Torso -->
        <ellipse cx="100" cy="118" rx="44" ry="48" fill="url(#owlBronze)" stroke="url(#owlBrass)" stroke-width="3.5"/>
        <!-- Brass Chest Plate -->
        <path d="M72 108 Q100 96 128 108 L120 150 Q100 160 80 150 Z" fill="#2A1C14" stroke="url(#owlBrass)" stroke-width="2"/>

        <!-- Clockwork Heart & Gear -->
        <g class="owl-gear">
          <circle cx="100" cy="124" r="16" fill="none" stroke="url(#owlBrass)" stroke-width="2.5" stroke-dasharray="5 3"/>
        </g>
        <circle class="owl-heart" cx="100" cy="124" r="9" fill="url(#heartGlow)" stroke="#E6C567" stroke-width="1.5"/>

        <!-- Head Group -->
        <g class="owl-head-group">
          <!-- Ear Tufts -->
          <polygon points="62,56 76,42 82,62" fill="url(#owlBrass)"/>
          <polygon points="138,56 124,42 118,62" fill="url(#owlBrass)"/>
          <!-- Head -->
          <ellipse cx="100" cy="72" rx="38" ry="30" fill="url(#owlBronze)" stroke="url(#owlBrass)" stroke-width="3.5"/>
          <!-- Scholar Glasses -->
          <circle cx="84" cy="72" r="14" fill="#1B1410" stroke="url(#owlBrass)" stroke-width="3.5"/>
          <circle cx="116" cy="72" r="14" fill="#1B1410" stroke="url(#owlBrass)" stroke-width="3.5"/>
          <line x1="98" y1="72" x2="102" y2="72" stroke="url(#owlBrass)" stroke-width="3.5"/>
          <!-- Pupils -->
          <g class="owl-pupils">
            <circle cx="84" cy="72" r="5.5" fill="#FFA726"/>
            <circle cx="116" cy="72" r="5.5" fill="#FFA726"/>
            <circle cx="86" cy="70" r="1.8" fill="#FFF8E1"/>
            <circle cx="118" cy="70" r="1.8" fill="#FFF8E1"/>
          </g>
          <!-- Eyelids (for blinking / sleeping) -->
          <g class="owl-eyelid" opacity="0">
            <rect x="70" y="58" width="28" height="28" rx="14" fill="#35251B" stroke="url(#owlBrass)" stroke-width="2"/>
            <rect x="102" y="58" width="28" height="28" rx="14" fill="#35251B" stroke="url(#owlBrass)" stroke-width="2"/>
          </g>
          <!-- Beak -->
          <polygon points="100,79 93,90 107,90" fill="url(#owlBrass)"/>
        </g>

        <!-- Claws -->
        <path d="M84 162 L80 172 M88 162 L88 172 M92 162 L96 172" stroke="url(#owlBrass)" stroke-width="3" stroke-linecap="round"/>
        <path d="M108 162 L104 172 M112 162 L112 172 M116 162 L120 172" stroke="url(#owlBrass)" stroke-width="3" stroke-linecap="round"/>

        <!-- Carried Book (visible in delivering state) -->
        <g class="owl-carried-book">
          <rect x="74" y="150" width="52" height="32" rx="4" fill="#EFE4CE" stroke="#C59B27" stroke-width="2.5"/>
          <line x1="100" y1="150" x2="100" y2="182" stroke="#8C6B16" stroke-width="2"/>
        </g>
      </g>
    </svg>
  `;
}

export function setOwlState(stageEl, state) {
  if (!stageEl) return;
  const safeState = OWL_STATES.includes(state) ? state : 'idle';
  stageEl.dataset.state = safeState;
}

export function playOwlDeliverySequence(stageEl, onDelivered) {
  if (!stageEl) {
    onDelivered?.();
    return;
  }
  const reduced =
    document.body.classList.contains('reduced-motion') ||
    document.body.classList.contains('animations-off') ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (reduced) {
    setOwlState(stageEl, 'delivering');
    onDelivered?.();
    return;
  }

  setOwlState(stageEl, 'thinking');
  setTimeout(() => setOwlState(stageEl, 'flying'), 420);
  setTimeout(() => {
    setOwlState(stageEl, 'delivering');
    onDelivered?.();
  }, 1050);
  setTimeout(() => setOwlState(stageEl, 'happy'), 2100);
  setTimeout(() => setOwlState(stageEl, 'idle'), 3500);
}
