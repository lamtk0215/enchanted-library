import { initDatabase, db, todayDateStr, clearAllLibraryData, migrateLegacyDataIfEmpty } from './database.js';
import { initRouter, navigate, onRouteChange, getRoute } from './router.js';
import { t, getLang, setLang, toggleLang } from './i18n.js';
import { getAllCategories, getMainCategories, addCustomSubcategory, deleteCustomCategory, getCategoryLabel, findCategoryByCodeOrName } from './categories.js';
import { createBookWithCopy, updateBook, permanentlyDeleteBook, restoreBook, getBookById, findBooksByIsbn } from './books.js';
import { addCopy, updateCopy, softDeleteCopy, getCopiesForBook, calculateProgress, getLocationLabel, getPlatformLabel } from './copies.js';
import { addNote, deleteNote, getNotesForBook } from './notes.js';
import { logReadingSession, deleteReadingLog, getLogsForBook, getRecentReadingLogs, computeReadingStats, getDailyRecommendation, getDailyRecommendations } from './reading.js';
import { addWishlistItem, updateWishlistItem, softDeleteWishlistItem, getAllWishlistItems, checkWishlistDuplicate, purchaseWishlistItem } from './wishlist.js';
import { searchLibrary } from './search.js';
import { compressCoverImage, rotateCompressedImage90, saveCompressedBookImage, getImageRecord, linkImageToBook, getThumbnailUrl, getFullCoverUrl, clearThumbnailCache, cleanupOrphanImagesAndCaches } from './images.js';
import { recognizeBookCover, summarizeBookKeyPointsWithAI } from './gemini.js';
import { isValidIsbn, startIsbnScanner, decodeIsbnFromImageFile } from './barcode.js';
import { createOwlSvgMarkup, playOwlDeliverySequence } from './owl.js';
import { evaluateAchievements } from './achievements.js';
import {
  TRIAL_LIMIT,
  getAllSettings,
  setSetting,
  getGeminiApiKey,
  hasPersonalGeminiApiKey,
  getTrialRemainingCount,
  setGeminiApiKey,
  removeGeminiApiKey,
  getAvailableLocations,
  getAvailablePlatforms,
  applyMotionPreferences,
  getStorageEstimate,
  requestPersistentStorage
} from './settings.js';
import {
  triggerBackupDownload,
  inspectBackupText,
  decryptBackupEnvelope,
  summarizeBackupPayload,
  restoreBackupPayload
} from './backup.js';

const APP_VERSION = '1.0.1';
const APP_UPDATED_AT = '2026-12-13 13:35';

const state = {
  libraryFormat: 'all',
  libraryQuery: '',
  libraryStatus: 'all',
  libraryCategory: 'all',
  librarySort: 'newest',
  libraryView: 'grid',
  libraryShowTrash: false,
  dailyRec: null
};

let activeBarcodeStop = null;
let thumbObserver = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${esc(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function openModal(title, bodyHtml, onMount) {
  const backdrop = document.getElementById('modal-backdrop');
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = bodyHtml;
  backdrop.hidden = false;
  if (onMount) onMount(body);
}

function closeModal() {
  if (activeBarcodeStop) {
    activeBarcodeStop();
    activeBarcodeStop = null;
  }
  const backdrop = document.getElementById('modal-backdrop');
  backdrop.hidden = true;
  document.getElementById('modal-body').innerHTML = '';
}

function updateChromeText() {
  document.getElementById('brand-title').textContent = t('app.title');
  document.getElementById('brand-tagline').textContent = t('app.tagline');
  document.getElementById('wax-seal-label').textContent = t('app.waxSeal');
  document.getElementById('offline-indicator').textContent = `● ${t('app.offline')}`;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
}

function updateOfflineBanner() {
  const pill = document.getElementById('offline-indicator');
  pill.hidden = navigator.onLine !== false;
}

function renderCoverPlaceholder(title, author = '', compact = false) {
  return `<div class="book-spine-placeholder">
    <span style="font-size:${compact ? '1rem' : '1.25rem'};opacity:0.85;" aria-hidden="true">📖</span>
    <span class="spine-title" ${compact ? 'style="font-size:0.7rem;"' : ''}>${esc(title)}</span>
    ${author && !compact ? `<span style="font-size:0.7rem;color:var(--brass-bright);">${esc(author)}</span>` : ''}
  </div>`;
}

function attachLazyThumbnails(container) {
  if (thumbObserver) thumbObserver.disconnect();
  const boxes = container.querySelectorAll('[data-cover-id]');
  if (!boxes.length) return;

  const loadBox = async (box) => {
    const id = box.dataset.coverId;
    if (!id || box.dataset.loaded) return;
    box.dataset.loaded = '1';
    try {
      const url = /^https?:\/\//i.test(id) ? id : await getThumbnailUrl(id);
      if (!url) return;
      const img = document.createElement('img');
      img.alt = box.dataset.coverAlt || '';
      img.onload = () => {
        box.innerHTML = '';
        box.appendChild(img);
      };
      img.onerror = () => {
        // Keep vintage book placeholder on load failure
      };
      img.src = url;
    } catch {
      // Keep vintage book placeholder on error
    }
  };

  if ('IntersectionObserver' in window) {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            loadBox(entry.target);
            thumbObserver.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '160px' }
    );
    boxes.forEach((box) => thumbObserver.observe(box));
  } else {
    boxes.forEach(loadBox);
  }
}

/* =========================================================
   VIEW 1: THE LOBBY
   ========================================================= */
async function renderLobby(main) {
  const [stats, recentLogs] = await Promise.all([
    computeReadingStats(),
    getRecentReadingLogs(5)
  ]);

  if (!Array.isArray(state.dailyRec) || state.dailyRec.length === 0) {
    state.dailyRec = await getDailyRecommendations({ count: 5 });
  }
  const recs = state.dailyRec;
  const lang = getLang();

  const recentBooksMap = new Map();
  for (const log of recentLogs) {
    if (!recentBooksMap.has(log.bookId)) {
      const b = await getBookById(log.bookId);
      if (b) recentBooksMap.set(log.bookId, b);
    }
  }

  main.innerHTML = `
    <section class="view-section">
      <!-- Owl Librarian Hero -->
      <div class="wood-panel">
        <div class="owl-stage" id="owl-stage" data-state="idle">
          ${createOwlSvgMarkup()}
        </div>
        <div style="text-align:center;" class="stack-sm">
          <h2>${esc(t('lobby.welcome'))}</h2>
          <p style="font-size:0.88rem;color:var(--text-secondary);">${esc(t('lobby.owlSubtitle'))}</p>
          <div style="margin-top:4px;">
            <button type="button" class="btn btn-brass" id="btn-ask-owl">${esc(t('lobby.askOwl'))}</button>
          </div>
        </div>
      </div>

      <!-- Quick Search -->
      <div class="search-input-wrap">
        <span class="search-icon" aria-hidden="true">🔍</span>
        <input type="search" class="input" id="lobby-quick-search" placeholder="${esc(t('lobby.quickSearch'))}" />
      </div>

      <!-- Daily Recommendation Parchment Card (5-Book Swipe Carousel) -->
      <div class="parchment-card" id="daily-rec-card">
        <div class="row-between" style="margin-bottom:10px;">
          <h3 style="color:var(--parchment-ink);">📜 ${esc(t('lobby.dailyRec'))}</h3>
          ${recs.length > 1 ? `<span class="rec-counter" id="rec-counter">1 / ${recs.length}</span>` : ''}
        </div>
        ${
          recs.length > 0
            ? `
          <div class="rec-carousel-track" id="rec-carousel-track">
            ${recs
              .map(
                (rec) => `
              <div class="rec-carousel-slide">
                <div style="display:grid;grid-template-columns:68px 1fr;gap:12px;align-items:start;">
                  <div class="book-cover-box" style="width:68px;border-radius:6px;" ${rec.book.coverImageId ? `data-cover-id="${esc(rec.book.coverImageId)}" data-cover-alt="${esc(rec.book.title)}"` : ''}>
                    ${renderCoverPlaceholder(rec.book.title, '', true)}
                  </div>
                  <div class="stack-sm" style="min-width:0;">
                    <div style="font-family:var(--font-serif);font-weight:700;font-size:1.05rem;">${esc(rec.book.title)}</div>
                    <div class="muted" style="font-size:0.84rem;">${esc((rec.book.authors || []).join(', ') || '—')}</div>
                    <div style="font-size:0.82rem;">📍 ${esc(rec.copy.format === 'physical' ? getLocationLabel(rec.copy.location, lang) : getPlatformLabel(rec.copy.platform, lang))}</div>
                    <div class="brass-progress"><div class="brass-progress-fill" style="width:${calculateProgress(rec.copy.currentPage, rec.copy.totalPages)}%;"></div></div>
                    <p class="muted" style="font-size:0.82rem;">${esc(t(`recReasons.${rec.reasonKey}`))}</p>
                    <div>
                      <button type="button" class="btn btn-wax btn-sm" data-open-book="${esc(rec.book.id)}">${esc(t('lobby.openBook'))}</button>
                    </div>
                  </div>
                </div>
              </div>`
              )
              .join('')}
          </div>
          ${
            recs.length > 1
              ? `<div class="rec-pagination-dots" id="rec-pagination-dots">
                  ${recs.map((_, idx) => `<button type="button" class="rec-dot ${idx === 0 ? 'active' : ''}" data-rec-idx="${idx}" aria-label="Slide ${idx + 1}"></button>`).join('')}
                </div>`
              : ''
          }
        `
            : `<p class="muted">${esc(t('lobby.noRec'))}</p>`
        }
      </div>

      <!-- Collection Summary Tiles (Clickable Deep-Links to My Library) -->
      <div class="grid-3">
        <button type="button" class="stat-tile stat-tile-btn" data-jump-filter="all"><span class="stat-value">${stats.totalBooks}</span><span class="stat-label">${esc(t('lobby.totalBooks'))}</span></button>
        <button type="button" class="stat-tile stat-tile-btn" data-jump-filter="physical"><span class="stat-value">${stats.physicalCount}</span><span class="stat-label">${esc(t('lobby.physicalBooks'))}</span></button>
        <button type="button" class="stat-tile stat-tile-btn" data-jump-filter="digital"><span class="stat-value">${stats.digitalCount}</span><span class="stat-label">${esc(t('lobby.digitalBooks'))}</span></button>
        <button type="button" class="stat-tile stat-tile-btn" data-jump-filter="reading"><span class="stat-value">${stats.readingCount}</span><span class="stat-label">${esc(t('lobby.readingNow'))}</span></button>
        <button type="button" class="stat-tile stat-tile-btn" data-jump-filter="completed"><span class="stat-value">${stats.completedCount}</span><span class="stat-label">${esc(t('lobby.completed'))}</span></button>
        <button type="button" class="stat-tile stat-tile-btn" data-jump-filter="unread"><span class="stat-value">${stats.unreadCount}</span><span class="stat-label">${esc(t('lobby.unread'))}</span></button>
      </div>

      <!-- Reading Statistics -->
      <div class="wood-panel">
        <div class="section-heading"><h3>📊 ${esc(t('lobby.readingStats'))}</h3></div>
        <div class="grid-2">
          <div class="stat-tile"><span class="stat-value">${stats.pagesThisMonth}</span><span class="stat-label">${esc(t('lobby.pagesThisMonth'))}</span></div>
          <div class="stat-tile"><span class="stat-value">${stats.pagesThisYear}</span><span class="stat-label">${esc(t('lobby.pagesThisYear'))}</span></div>
          <div class="stat-tile"><span class="stat-value">${stats.streakDays}</span><span class="stat-label">${esc(t('lobby.streakDays'))}</span></div>
          <div class="stat-tile"><span class="stat-value">${stats.averageRating ?? '—'}</span><span class="stat-label">${esc(t('lobby.avgRating'))}</span></div>
        </div>
        <div style="margin-top:10px;font-size:0.86rem;color:var(--text-secondary);">
          ${esc(t('lobby.favCategory'))}: <strong style="color:var(--brass-bright);">${esc(stats.favCategory ? getCategoryLabel(stats.favCategory, lang) : t('app.none'))}</strong>
        </div>
      </div>

      <!-- Recent Reading Activity -->
      <div class="wood-panel">
        <div class="section-heading"><h3>🕯️ ${esc(t('lobby.recentActivity'))}</h3></div>
        ${
          recentLogs.length
            ? `<div class="stack-sm">
                ${recentLogs
                  .map((log) => {
                    const b = recentBooksMap.get(log.bookId);
                    return `
                    <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border-subtle);">
                      <div style="min-width:0;">
                        <div style="font-weight:600;font-size:0.92rem;">${esc(b ? b.title : 'Book')}</div>
                        <div style="font-size:0.78rem;color:var(--text-muted);">${esc(log.date)} · +${log.pagesRead} pp${log.durationMinutes ? ` · ${log.durationMinutes} min` : ''}</div>
                      </div>
                      ${b ? `<button type="button" class="btn btn-secondary btn-sm" data-open-book="${esc(b.id)}">${esc(t('lobby.openBook'))}</button>` : ''}
                    </div>`;
                  })
                  .join('')}
              </div>`
            : `<p style="font-size:0.88rem;color:var(--text-muted);">${esc(t('lobby.noActivity'))}</p>`
        }
      </div>

      <!-- Forgotten Books -->
      <div class="wood-panel">
        <div class="section-heading"><h3>🕸️ ${esc(t('lobby.forgottenBooks'))}</h3></div>
        ${
          stats.forgottenBooks.length
            ? `<div class="stack-sm">
                ${stats.forgottenBooks
                  .slice(0, 5)
                  .map(
                    ({ book, copy }) => `
                    <div class="row-between" style="padding:6px 0;border-bottom:1px solid var(--border-subtle);">
                      <div>
                        <div style="font-weight:600;font-size:0.9rem;">${esc(book.title)}</div>
                        <div style="font-size:0.78rem;color:var(--text-muted);">${esc(copy.lastReadDate || copy.createdAt.slice(0, 10))}</div>
                      </div>
                      <button type="button" class="btn btn-secondary btn-sm" data-open-book="${esc(book.id)}">${esc(t('lobby.openBook'))}</button>
                    </div>`
                  )
                  .join('')}
              </div>`
            : `<p style="font-size:0.88rem;color:var(--text-muted);">${esc(t('lobby.noForgotten'))}</p>`
        }
      </div>
    </section>
  `;

  attachLazyThumbnails(main);

  main.querySelectorAll('[data-jump-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.jumpFilter;
      state.libraryFormat = 'all';
      state.libraryStatus = 'all';
      state.libraryCategory = 'all';
      state.libraryQuery = '';
      state.libraryShowTrash = false;
      if (f === 'physical' || f === 'digital') {
        state.libraryFormat = f;
      } else if (f === 'reading' || f === 'completed' || f === 'unread') {
        state.libraryStatus = f;
      }
      navigate('library');
    });
  });

  main.querySelector('#lobby-quick-search')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      state.libraryQuery = e.target.value.trim();
      navigate('library');
    }
  });

  const recTrack = main.querySelector('#rec-carousel-track');
  const recCounter = main.querySelector('#rec-counter');
  const recDots = Array.from(main.querySelectorAll('#rec-pagination-dots .rec-dot'));
  if (recTrack && recs.length > 1) {
    let scrollRaf = null;
    const syncActiveSlide = () => {
      scrollRaf = null;
      const w = recTrack.clientWidth || 1;
      const activeIdx = Math.max(0, Math.min(recs.length - 1, Math.round(recTrack.scrollLeft / w)));
      if (recCounter) recCounter.textContent = `${activeIdx + 1} / ${recs.length}`;
      recDots.forEach((dot, idx) => dot.classList.toggle('active', idx === activeIdx));
    };
    recTrack.addEventListener(
      'scroll',
      () => {
        if (!scrollRaf) scrollRaf = requestAnimationFrame(syncActiveSlide);
      },
      { passive: true }
    );
    recDots.forEach((dot) => {
      dot.addEventListener('click', () => {
        const idx = Number(dot.dataset.recIdx) || 0;
        const w = recTrack.clientWidth || 0;
        recTrack.scrollTo({ left: idx * w, behavior: 'smooth' });
      });
    });
  }

  main.querySelectorAll('[data-open-book]').forEach((btn) => {
    btn.addEventListener('click', () => openBookDetailModal(btn.dataset.openBook));
  });

  main.querySelector('#btn-ask-owl')?.addEventListener('click', async () => {
    const stageEl = main.querySelector('#owl-stage');
    const nextRecs = await getDailyRecommendations({ count: 5, forceRandom: true });
    playOwlDeliverySequence(stageEl, () => {
      state.dailyRec = nextRecs;
      renderCurrentRoute();
    });
  });
}

/* =========================================================
   VIEW 2: MY LIBRARY
   ========================================================= */
async function renderLibrary(main) {
  const [items, categories] = await Promise.all([
    searchLibrary({
      query: state.libraryQuery,
      format: state.libraryFormat,
      status: state.libraryStatus,
      categoryId: state.libraryCategory,
      sortBy: state.librarySort,
      includeDeleted: state.libraryShowTrash
    }),
    getMainCategories()
  ]);

  const lang = getLang();

  main.innerHTML = `
    <section class="view-section">
      <div class="row-between">
        <h2>🏛️ ${esc(t('library.title'))}</h2>
        <div class="row-wrap">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-view">
            ${state.libraryView === 'grid' ? `☰ ${esc(t('library.listView'))}` : `⊞ ${esc(t('library.gridView'))}`}
          </button>
          <button type="button" class="btn ${state.libraryShowTrash ? 'btn-danger' : 'btn-secondary'} btn-sm" id="btn-toggle-trash">
            🗑️ ${esc(t('library.showTrash'))}
          </button>
        </div>
      </div>

      <!-- Format Filter -->
      <div class="segmented" role="tablist">
        <button type="button" class="${state.libraryFormat === 'all' ? 'active' : ''}" data-format="all">${esc(t('library.allFormats'))}</button>
        <button type="button" class="${state.libraryFormat === 'physical' ? 'active' : ''}" data-format="physical">📕 ${esc(t('library.physical'))}</button>
        <button type="button" class="${state.libraryFormat === 'digital' ? 'active' : ''}" data-format="digital">📱 ${esc(t('library.digital'))}</button>
      </div>

      <!-- Sticky Search & Filters -->
      <div class="search-bar stack-sm">
        <div class="search-input-wrap">
          <span class="search-icon" aria-hidden="true">🔍</span>
          <input type="search" class="input" id="lib-search-input" value="${esc(state.libraryQuery)}" placeholder="${esc(t('library.searchPlaceholder'))}" />
        </div>
        <div class="grid-3">
          <select class="select" id="lib-filter-status" aria-label="${esc(t('library.filterStatus'))}">
            <option value="all">${esc(t('library.filterStatus'))}: ${esc(t('app.all'))}</option>
            <option value="unread" ${state.libraryStatus === 'unread' ? 'selected' : ''}>${esc(t('book.unread'))}</option>
            <option value="reading" ${state.libraryStatus === 'reading' ? 'selected' : ''}>${esc(t('book.reading'))}</option>
            <option value="completed" ${state.libraryStatus === 'completed' ? 'selected' : ''}>${esc(t('book.completed'))}</option>
          </select>
          <select class="select" id="lib-filter-cat" aria-label="${esc(t('library.filterCategory'))}">
            <option value="all">${esc(t('library.filterCategory'))}: ${esc(t('app.all'))}</option>
            ${categories
              .map(
                (c) => `<option value="${esc(c.id)}" ${state.libraryCategory === c.id ? 'selected' : ''}>${esc(getCategoryLabel(c, lang))}</option>`
              )
              .join('')}
          </select>
          <select class="select" id="lib-sort" aria-label="Sort">
            <option value="newest" ${state.librarySort === 'newest' ? 'selected' : ''}>${esc(t('library.sortNewest'))}</option>
            <option value="title" ${state.librarySort === 'title' ? 'selected' : ''}>${esc(t('library.sortTitle'))}</option>
            <option value="author" ${state.librarySort === 'author' ? 'selected' : ''}>${esc(t('library.sortAuthor'))}</option>
            <option value="rating" ${state.librarySort === 'rating' ? 'selected' : ''}>${esc(t('library.sortRating'))}</option>
          </select>
        </div>
        ${
          state.libraryFormat !== 'all' ||
          state.libraryStatus !== 'all' ||
          state.libraryCategory !== 'all' ||
          state.libraryQuery.trim() ||
          state.libraryShowTrash
            ? `<div class="row-between" style="padding-top:4px;">
                <div class="row-wrap">
                  ${state.libraryFormat !== 'all' ? `<span class="chip">${esc(t(`library.${state.libraryFormat}`))}</span>` : ''}
                  ${state.libraryStatus !== 'all' ? `<span class="chip chip-olive">${esc(t(`book.${state.libraryStatus}`))}</span>` : ''}
                  ${
                    state.libraryCategory !== 'all'
                      ? `<span class="chip chip-amber">${esc(getCategoryLabel(categories.find((c) => c.id === state.libraryCategory), lang))}</span>`
                      : ''
                  }
                  ${state.libraryShowTrash ? `<span class="chip">${esc(t('library.showTrash'))}</span>` : ''}
                </div>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-filters" style="min-height:32px;padding:2px 10px;">
                  ✕ ${lang === 'zh-HK' ? '清除篩選' : 'Reset'}
                </button>
              </div>`
            : ''
        }
      </div>

      <!-- Results -->
      ${
        items.length === 0
          ? `<div class="empty-state"><div class="empty-icon">📚</div><p>${esc(t('library.empty'))}</p></div>`
          : state.libraryView === 'grid'
          ? `<div class="book-grid">
              ${items
                .map(({ book, copies }) => {
                  const primary = copies[0];
                  const prog = primary ? calculateProgress(primary.currentPage, primary.totalPages) : 0;
                  return `
                  <button type="button" class="book-card" data-book-id="${esc(book.id)}">
                    <div class="book-cover-box" ${book.coverImageId ? `data-cover-id="${esc(book.coverImageId)}" data-cover-alt="${esc(book.title)}"` : ''}>
                      ${renderCoverPlaceholder(book.title, (book.authors || [])[0] || '')}
                    </div>
                    <div class="book-card-body">
                      <div class="book-title">${esc(book.title)}</div>
                      <div class="book-author">${esc((book.authors || []).join(', ') || '—')}</div>
                      <div class="row-wrap">
                        <span class="chip">${esc(t('library.copiesCount', { n: copies.length }))}</span>
                        ${primary ? `<span class="chip chip-olive">${esc(t(`book.${primary.status}`))}</span>` : ''}
                      </div>
                      ${primary && primary.totalPages > 0 ? `<div class="brass-progress"><div class="brass-progress-fill" style="width:${prog}%;"></div></div>` : ''}
                    </div>
                  </button>`;
                })
                .join('')}
            </div>`
          : `<div class="book-list">
              ${items
                .map(({ book, copies, category }) => {
                  const primary = copies[0];
                  return `
                  <button type="button" class="book-list-item" data-book-id="${esc(book.id)}">
                    <div class="book-cover-box" ${book.coverImageId ? `data-cover-id="${esc(book.coverImageId)}" data-cover-alt="${esc(book.title)}"` : ''}>
                      ${renderCoverPlaceholder(book.title, '', true)}
                    </div>
                    <div class="stack-sm" style="min-width:0;">
                      <div class="book-title">${esc(book.title)}</div>
                      <div class="book-author">${esc((book.authors || []).join(', ') || '—')}</div>
                      <div class="row-wrap">
                        ${category ? `<span class="chip">${esc(getCategoryLabel(category, lang))}</span>` : ''}
                        <span class="chip">${esc(t('library.copiesCount', { n: copies.length }))}</span>
                        ${primary ? `<span class="chip chip-amber">${esc(primary.format === 'physical' ? primary.location : primary.platform)}</span>` : ''}
                      </div>
                    </div>
                  </button>`;
                })
                .join('')}
            </div>`
      }
    </section>
  `;

  attachLazyThumbnails(main);

  main.querySelectorAll('[data-format]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.libraryFormat = btn.dataset.format;
      renderLibrary(main);
    });
  });

  main.querySelector('#btn-reset-filters')?.addEventListener('click', () => {
    state.libraryFormat = 'all';
    state.libraryStatus = 'all';
    state.libraryCategory = 'all';
    state.libraryQuery = '';
    state.libraryShowTrash = false;
    renderLibrary(main);
  });

  main.querySelector('#btn-toggle-view')?.addEventListener('click', () => {
    state.libraryView = state.libraryView === 'grid' ? 'list' : 'grid';
    renderLibrary(main);
  });

  main.querySelector('#btn-toggle-trash')?.addEventListener('click', () => {
    state.libraryShowTrash = !state.libraryShowTrash;
    renderLibrary(main);
  });

  let searchTimer;
  main.querySelector('#lib-search-input')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.libraryQuery = e.target.value;
      renderLibrary(main);
    }, 180);
  });

  main.querySelector('#lib-filter-status')?.addEventListener('change', (e) => {
    state.libraryStatus = e.target.value;
    renderLibrary(main);
  });

  main.querySelector('#lib-filter-cat')?.addEventListener('change', (e) => {
    state.libraryCategory = e.target.value;
    renderLibrary(main);
  });

  main.querySelector('#lib-sort')?.addEventListener('change', (e) => {
    state.librarySort = e.target.value;
    renderLibrary(main);
  });

  main.querySelectorAll('[data-book-id]').forEach((el) => {
    el.addEventListener('click', () => openBookDetailModal(el.dataset.bookId));
  });
}

/* =========================================================
   BOOK DETAIL MODAL (COPIES, JOURNAL, NOTES, EDIT, DELETE)
   ========================================================= */
async function openBookDetailModal(bookId) {
  const [book, copies, notes, logs, categories] = await Promise.all([
    getBookById(bookId),
    getCopiesForBook(bookId, { includeDeleted: false }),
    getNotesForBook(bookId),
    getLogsForBook(bookId),
    getAllCategories()
  ]);
  if (!book) return;

  const cat = categories.find((c) => c.id === book.categoryId);
  const coverUrl = (book.coverImageId ? await getFullCoverUrl(book.coverImageId) : null) || book.externalCoverUrl || null;

  openModal(
    book.title,
    `
      <div class="stack-md">
        ${book.deletedAt ? `<div class="notice-box danger">${esc(t('library.deletedNotice'))}</div>` : ''}
        ${book.needsReview ? `<div class="notice-box">⚠️ ${esc(t('library.needsReview'))}</div>` : ''}

        <div style="display:grid;grid-template-columns:96px 1fr;gap:14px;align-items:start;">
          <div class="book-cover-box" id="detail-cover-box" style="width:96px;border-radius:8px;">
            ${
              coverUrl
                ? `<img src="${coverUrl}" alt="${esc(book.title)}" id="detail-cover-img" />`
                : renderCoverPlaceholder(book.title, '', true)
            }
          </div>
          <div class="stack-sm">
            ${book.subtitle ? `<div style="color:var(--text-secondary);font-size:0.9rem;">${esc(book.subtitle)}</div>` : ''}
            <div style="font-size:0.88rem;"><strong>${esc((book.authors || []).join(', ') || '—')}</strong></div>
            <div class="row-wrap">
              <span class="chip">${esc(getCategoryLabel(cat))}</span>
              ${book.subcategory ? `<span class="chip chip-olive">${esc(book.subcategory)}</span>` : ''}
            </div>
            <div style="font-size:0.8rem;color:var(--text-muted);">
              ${book.isbn13 ? `ISBN-13: ${esc(book.isbn13)} ` : ''}
              ${book.publisher ? `· ${esc(book.publisher)} ` : ''}
              ${book.publicationYear ? `(${book.publicationYear})` : ''}
            </div>
          </div>
        </div>

        ${book.description ? `<p style="font-size:0.88rem;color:var(--text-secondary);">${esc(book.description)}</p>` : ''}

        <div class="row-wrap">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-edit-book">✏️ ${esc(t('library.editBook'))}</button>
          <button type="button" class="btn btn-brass btn-sm" id="btn-add-copy">➕ ${esc(t('library.addCopy'))}</button>
          ${
            book.deletedAt
              ? `<button type="button" class="btn btn-brass btn-sm" id="btn-restore-book">♻️ ${esc(t('library.restoreBook'))}</button>`
              : `<button type="button" class="btn btn-danger btn-sm" id="btn-delete-book">🗑️ ${esc(t('library.deleteBook'))}</button>`
          }
        </div>

        <!-- Book Copies -->
        <div class="stack-sm">
          <h4 style="color:var(--brass-bright);">${esc(t('library.copies'))} (${copies.length})</h4>
          ${
            copies.length === 0
              ? `<p style="font-size:0.86rem;color:var(--text-muted);">${esc(t('library.noCopies'))}</p>`
              : copies
                  .map((c) => {
                    const prog = calculateProgress(c.currentPage, c.totalPages);
                    const effectiveDigitalUrl =
                      String(c.digitalUrl || '').trim() ||
                      (c.format === 'digital' && c.platform === 'Apple Books' ? 'ibooks://' : '');
                    const isHttpUrl = /^https?:\/\//i.test(effectiveDigitalUrl);
                    const reminderText = c.status !== 'completed' ? formatReminderBadge(c, getLang()).trim() : '';
                    return `
                    <div class="wood-panel" style="padding:12px;">
                      <div class="copy-card-header">
                        <div class="copy-card-badges">
                          <span class="chip">${c.format === 'physical' ? `📕 ${esc(t('book.physical'))}` : `📱 ${esc(t('book.digital'))}`}</span>
                          <span class="chip chip-olive">${esc(t(`book.${c.status}`))}</span>
                        </div>
                        <div class="copy-card-actions">
                          ${
                            c.status !== 'completed'
                              ? `<button type="button" class="btn btn-secondary btn-sm btn-copy-icon${reminderText ? ' btn-reminder-active' : ''}" data-alarm-copy="${esc(c.id)}" title="${esc(reminderText ? `${getLang() === 'zh-HK' ? '閱讀提醒' : 'Reading Reminder'}: ${reminderText}` : (getLang() === 'zh-HK' ? '設定閱讀提醒' : 'Set Reading Reminder'))}" aria-label="${esc(getLang() === 'zh-HK' ? '設定閱讀提醒' : 'Set Reading Reminder')}">🔔</button>`
                              : ''
                          }
                          <button type="button" class="btn btn-secondary btn-sm" data-edit-copy="${esc(c.id)}">${esc(t('app.edit'))}</button>
                          <button type="button" class="btn btn-danger btn-sm btn-copy-icon" data-del-copy="${esc(c.id)}" aria-label="${esc(t('app.delete'))}">✕</button>
                        </div>
                      </div>
                      <div class="copy-card-meta">
                        <span>${
                          c.format === 'physical'
                            ? `📍 ${esc(getLocationLabel(c.location, getLang()))}${c.isBorrowed ? ` · 🤝 ${esc(t('book.borrowed'))}: ${esc(c.borrower)}` : ''}`
                            : `📲 ${esc(getPlatformLabel(c.platform, getLang()))}${effectiveDigitalUrl ? ` · <a href="${esc(effectiveDigitalUrl)}"${isHttpUrl ? ' target="_blank" rel="noopener noreferrer"' : ''}>Link</a>` : ''}`
                        }</span>
                        ${c.rating ? `<span class="chip chip-amber" style="padding:2px 7px;font-size:0.72rem;white-space:nowrap;">★ ${c.rating}/5</span>` : ''}
                        ${reminderText ? `<span class="chip" style="padding:2px 7px;font-size:0.72rem;white-space:nowrap;">🔔 ${esc(reminderText)}</span>` : ''}
                      </div>
                      <div class="row-between" style="font-size:0.8rem;margin-bottom:4px;">
                        <span>${esc(t('book.progress'))}: ${c.currentPage} / ${c.totalPages || '?'} (${prog}%)</span>
                        <button type="button" class="btn btn-brass btn-sm" data-log-copy="${esc(c.id)}">✒️ ${esc(t('library.logReading'))}</button>
                      </div>
                      <div class="brass-progress"><div class="brass-progress-fill" style="width:${prog}%;"></div></div>
                    </div>`;
                  })
                  .join('')
          }
        </div>

        <!-- Reading Journal -->
        <div class="stack-sm">
          <h4 style="color:var(--brass-bright);">${esc(t('library.readingJournal'))} (${logs.length})</h4>
          ${
            logs.length === 0
              ? `<p style="font-size:0.85rem;color:var(--text-muted);">${esc(t('journal.noLogs'))}</p>`
              : logs
                  .map(
                    (l) => `
                  <div class="row-between" style="padding:8px;border:1px solid var(--border-subtle);border-radius:8px;">
                    <div style="font-size:0.84rem;">
                      <div><strong>${esc(l.date)}</strong> · +${l.pagesRead} pp ${l.startPage !== null && l.endPage !== null ? `(p.${l.startPage}→${l.endPage})` : ''} ${l.durationMinutes ? `· ${l.durationMinutes} min` : ''}</div>
                      ${l.notes ? `<div style="color:var(--text-secondary);">${esc(l.notes)}</div>` : ''}
                    </div>
                    <button type="button" class="btn btn-danger btn-sm" data-del-log="${esc(l.id)}">✕</button>
                  </div>`
                  )
                  .join('')
          }
        </div>

        <!-- Personal Notes -->
        <div class="stack-sm">
          <h4 style="color:var(--brass-bright);">${esc(t('library.notes'))} (${notes.length})</h4>
          <form id="note-add-form" class="stack-sm">
            <textarea class="textarea" name="content" placeholder="${esc(t('library.addNote'))}…" required style="min-height:68px;"></textarea>
            <button type="submit" class="btn btn-secondary btn-sm">${esc(t('library.addNote'))}</button>
          </form>
          ${notes
            .map(
              (n) => `
              <div class="parchment-card" style="padding:10px 12px;">
                <div class="row-between">
                  <span class="muted" style="font-size:0.75rem;">${esc(n.createdAt.slice(0, 10))}</span>
                  <button type="button" class="btn btn-sm" style="color:var(--crimson-wax);" data-del-note="${esc(n.id)}">✕</button>
                </div>
                <p style="font-size:0.9rem;margin-top:4px;white-space:pre-wrap;">${esc(n.content)}</p>
              </div>`
            )
            .join('')}
        </div>

        <!-- Online Book Synopsis -->
        <div class="wood-panel stack-sm">
          <div class="synopsis-card-header">
            <h4 class="synopsis-card-title">🌐 ${getLang() === 'zh-HK' ? '網上書籍簡介' : 'Online Book Synopsis'}</h4>
            <button type="button" class="btn btn-secondary btn-sm synopsis-search-btn" id="btn-fetch-synopsis">
              🔍 ${getLang() === 'zh-HK' ? '網上搜尋簡介' : 'Search Online'}
            </button>
          </div>
          <div id="detail-synopsis-box" class="synopsis-card-body">${
            book.onlineSynopsis
              ? `<div class="synopsis-text">${esc(book.onlineSynopsis)}</div>`
              : `<p style="color:var(--text-muted);">${esc(getLang() === 'zh-HK' ? '尚未搜尋網上簡介，點擊右上按鈕即可查詢。' : 'No online synopsis fetched yet. Tap Search Online above.')}</p>`
          }</div>
        </div>

        <!-- AI 5 Key Takeaways (Clearly Labeled as AI Summary) -->
        <div class="wood-panel stack-sm">
          <div class="row-between">
            <div class="row-wrap">
              <h4 style="color:var(--brass-bright);">✨ ${getLang() === 'zh-HK' ? '本書五大重點' : '5 Key Takeaways'}</h4>
              <span class="chip chip-amber">${getLang() === 'zh-HK' ? 'AI 總結' : 'AI Summary'}</span>
            </div>
            <button type="button" class="btn btn-brass btn-sm" id="btn-ai-keypoints">
              ✨ ${getLang() === 'zh-HK' ? 'AI 搜尋總結' : 'Generate (AI)'}
            </button>
          </div>
          <div id="detail-keypoints-note" style="font-size:0.76rem;color:var(--text-muted);">
            ${esc(
              book.aiKeyPointsSource === 'standard'
                ? getLang() === 'zh-HK'
                  ? '註：以下內容由 Gemini 標準 AI 生成（依書目資訊與筆記整理），屬 AI 總結，僅供參考。'
                  : 'Note: Generated via standard Gemini AI (using book details & notes) — AI summary for reference only.'
                : getLang() === 'zh-HK'
                  ? '註：以下內容由 Gemini AI 透過網上搜尋整理而成，屬 AI 總結，僅供參考。'
                  : 'Note: Generated via Gemini AI Search — AI summary for reference only.'
            )}
          </div>
          <div id="detail-keypoints-box">
            ${
              Array.isArray(book.aiKeyPoints) && book.aiKeyPoints.length > 0
                ? `<ol style="margin:6px 0 0 18px;padding:0;display:flex;flex-direction:column;gap:6px;font-size:0.88rem;color:var(--parchment);">
                    ${book.aiKeyPoints.map((pt) => `<li>${esc(pt)}</li>`).join('')}
                  </ol>`
                : `<p style="font-size:0.86rem;color:var(--text-muted);">${esc(getLang() === 'zh-HK' ? '尚未產生 AI 重點總結，點擊上方按鈕即可由 AI 搜尋並歸納 5 個重點。' : 'No AI key points yet. Tap Generate (AI) above to summarize 5 key takeaways.')}</p>`
            }
          </div>
        </div>
      </div>
    `,
    (body) => {
      const detailImg = body.querySelector('#detail-cover-img');
      if (detailImg) {
        detailImg.onerror = () => {
          const box = body.querySelector('#detail-cover-box');
          if (box) box.innerHTML = renderCoverPlaceholder(book.title, '', true);
        };
      }
      body.querySelector('#btn-edit-book')?.addEventListener('click', () => openBookFormModal({ book }));
      body.querySelector('#btn-add-copy')?.addEventListener('click', () => openCopyFormModal(book.id));

      body.querySelector('#btn-delete-book')?.addEventListener('click', async () => {
        const lang = getLang();
        const ok = window.confirm(
          lang === 'zh-HK'
            ? `確定要徹底刪除「${book.title}」及其封面圖片、副本與筆記嗎？此操作將立即釋放本機儲存空間。`
            : `Permanently delete "${book.title}" along with its cover image, copies, and notes? This will immediately free local storage.`
        );
        if (!ok) return;
        await permanentlyDeleteBook(book.id);
        clearThumbnailCache();
        await getStorageEstimate();
        state.dailyRec = null;
        showToast(lang === 'zh-HK' ? '已徹底刪除書籍並釋放本機空間' : 'Book and cover permanently deleted', 'info');
        closeModal();
        renderCurrentRoute();
      });

      body.querySelector('#btn-restore-book')?.addEventListener('click', async () => {
        await restoreBook(book.id);
        showToast(t('book.restored'), 'success');
        closeModal();
        renderCurrentRoute();
      });

      body.querySelectorAll('[data-alarm-copy]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const copy = copies.find((c) => c.id === btn.dataset.alarmCopy);
          if (copy) openReminderModal(book, copy);
        });
      });

      body.querySelectorAll('[data-edit-copy]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const copy = copies.find((c) => c.id === btn.dataset.editCopy);
          openCopyFormModal(book.id, copy);
        });
      });

      body.querySelectorAll('[data-del-copy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await softDeleteCopy(btn.dataset.delCopy);
          showToast(t('book.copyDeleted'), 'info');
          openBookDetailModal(book.id);
        });
      });

      body.querySelectorAll('[data-log-copy]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const copy = copies.find((c) => c.id === btn.dataset.logCopy);
          openReadingLogModal(book.id, copy);
        });
      });

      body.querySelectorAll('[data-del-log]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await deleteReadingLog(btn.dataset.delLog);
          showToast(t('journal.deleted'), 'info');
          openBookDetailModal(book.id);
        });
      });

      body.querySelector('#note-add-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        await addNote({ bookId: book.id, content: fd.get('content') });
        openBookDetailModal(book.id);
      });

      body.querySelectorAll('[data-del-note]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await deleteNote(btn.dataset.delNote);
          openBookDetailModal(book.id);
        });
      });

      body.querySelector('#btn-fetch-synopsis')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const lang = getLang();
        const box = body.querySelector('#detail-synopsis-box');
        if (navigator.onLine === false) {
          showToast(lang === 'zh-HK' ? '離線狀態下無法網上搜尋' : 'Offline — cannot search online', 'error');
          return;
        }
        btn.disabled = true;
        box.innerHTML = `<div class="notice-box">🔍 ${esc(lang === 'zh-HK' ? '正在網上搜尋書籍簡介…' : 'Searching online synopsis…')}</div>`;
        try {
          const isbn = book.isbn13 || book.isbn10 || '';
          const query = [book.title, ...(book.authors || [])].filter(Boolean).join(' ');
          let matches = isbn ? await lookupPublicBookApis({ isbn }) : [];
          let desc = matches.find((m) => m.description)?.description || '';
          if (!desc && query) {
            matches = await lookupPublicBookApis({ query });
            desc = matches.find((m) => m.description)?.description || '';
          }
          if (desc) {
            await updateBook(book.id, { onlineSynopsis: desc });
            box.innerHTML = `<div class="synopsis-text">${esc(desc)}</div>`;
            showToast(lang === 'zh-HK' ? '已更新網上書籍簡介' : 'Online synopsis saved', 'success');
          } else {
            box.innerHTML = `<p style="color:var(--text-muted);">${esc(lang === 'zh-HK' ? '公開資料庫暫無此書詳細簡介。' : 'No online synopsis found in public databases.')}</p>`;
          }
        } catch (err) {
          box.innerHTML = `<div class="notice-box danger">${esc(err.message)}</div>`;
        } finally {
          btn.disabled = false;
        }
      });

      body.querySelector('#btn-ai-keypoints')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const lang = getLang();
        const box = body.querySelector('#detail-keypoints-box');
        const noteEl = body.querySelector('#detail-keypoints-note');
        btn.disabled = true;
        box.innerHTML = `<div class="notice-box">✨ ${esc(lang === 'zh-HK' ? '正在由 Gemini AI 搜尋並總結五大重點…' : 'Generating 5 key takeaways with Gemini AI Search…')}</div>`;
        try {
          const { points, usedSearch } = await summarizeBookKeyPointsWithAI(book, lang, {
            notes,
            onStatus: (info) => {
              if (info.phase === 'fallback_standard') {
                box.innerHTML = `<div class="notice-box">🔄 ${esc(
                  lang === 'zh-HK'
                    ? `Google 搜尋接地受限（HTTP ${info.status}），正自動切換為標準 Gemini AI 生成五大重點…`
                    : `Search Grounding limited (HTTP ${info.status}); automatically falling back to standard Gemini AI generation…`
                )}</div>`;
              } else if (info.phase === 'retrying') {
                box.innerHTML = `<div class="notice-box">⏳ ${esc(
                  lang === 'zh-HK'
                    ? `遇到頻率限制（HTTP ${info.status}），將於 ${info.delaySec} 秒後自動重試（第 ${info.attempt}/${info.maxRetries} 次）…`
                    : `Rate limited (HTTP ${info.status}) — retrying in ${info.delaySec}s (attempt ${info.attempt}/${info.maxRetries})…`
                )}</div>`;
              }
            }
          });
          const source = usedSearch ? 'search' : 'standard';
          await updateBook(book.id, { aiKeyPoints: points, aiKeyPointsSource: source });
          if (noteEl) {
            noteEl.textContent = usedSearch
              ? lang === 'zh-HK'
                ? '註：以下內容由 Gemini AI 透過網上搜尋整理而成，屬 AI 總結，僅供參考。'
                : 'Note: Generated via Gemini AI Search — AI summary for reference only.'
              : lang === 'zh-HK'
                ? '註：以下內容由 Gemini 標準 AI 生成（依書目資訊與筆記整理），屬 AI 總結，僅供參考。'
                : 'Note: Generated via standard Gemini AI (using book details & notes) — AI summary for reference only.';
          }
          box.innerHTML = `<ol style="margin:6px 0 0 18px;padding:0;display:flex;flex-direction:column;gap:6px;font-size:0.88rem;color:var(--parchment);">
            ${points.map((pt) => `<li>${esc(pt)}</li>`).join('')}
          </ol>`;
          showToast(
            usedSearch
              ? lang === 'zh-HK'
                ? '已完成 AI 搜尋五大重點總結'
                : 'AI Search 5 key takeaways saved'
              : lang === 'zh-HK'
                ? '已完成標準 AI 五大重點總結'
                : 'Standard AI 5 key takeaways saved',
            'success'
          );
        } catch (err) {
          let msg = err.message;
          if (err.code === 'OFFLINE') msg = t('ai.offlineMsg');
          else if (err.code === 'NO_API_KEY') msg = t('ai.noKeyMsg');
          else if (err.code === 'INVALID_KEY') msg = t('ai.errInvalidKey');
          else if (err.code === 'RATE_LIMIT') {
            msg =
              lang === 'zh-HK'
                ? `Gemini API 配額或頻率受限（${err.message || 'HTTP 429'}）`
                : `Gemini API quota / rate limit (${err.message || 'HTTP 429'})`;
          } else if (err.code === 'SERVER_OVERLOADED') msg = t('ai.errOverloaded');
          const detail = err.detail || (err.message && err.message !== msg ? err.message : '');
          box.innerHTML = `<div class="notice-box danger">
            <div>${esc(msg)}</div>
            ${detail ? `<div style="margin-top:6px;font-size:0.76rem;opacity:0.85;font-family:var(--font-mono);word-break:break-word;">${esc(detail)}</div>` : ''}
          </div>`;
        } finally {
          btn.disabled = false;
        }
      });
    }
  );
}

/* =========================================================
   BOOK / COPY / READING LOG FORMS
   ========================================================= */
function mapGoogleBooksVolume(item) {
  const info = item?.volumeInfo || {};
  const ids = info.industryIdentifiers || [];
  const isbn13 = ids.find((x) => x.type === 'ISBN_13')?.identifier || '';
  const isbn10 = ids.find((x) => x.type === 'ISBN_10')?.identifier || '';
  const thumb = info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail || '';
  const coverUrl = thumb ? thumb.replace(/^http:\/\//i, 'https://') : '';
  const yearMatch = String(info.publishedDate || '').match(/\d{4}/);
  const categoryHint = (info.categories || [])[0] || '';
  return {
    title: info.title || '',
    subtitle: info.subtitle || '',
    authors: info.authors || [],
    isbn13: isbn13.replace(/[^0-9]/g, ''),
    isbn10: isbn10.replace(/[^0-9Xx]/g, '').toUpperCase(),
    publisher: info.publisher || '',
    publicationYear: yearMatch ? Number(yearMatch[0]) : null,
    description: info.description || '',
    totalPages: Number(info.pageCount) || 0,
    categoryHint,
    subcategory: categoryHint,
    coverUrl
  };
}

async function fetchJsonWithTimeout(url, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function mapAppleBooksItem(item) {
  const rawArt = item?.artworkUrl100 || item?.artworkUrl60 || '';
  const coverUrl = rawArt
    ? rawArt.replace(/100x100bb/i, '600x600bb').replace(/^http:\/\//i, 'https://')
    : '';
  const yearMatch = String(item?.releaseDate || '').match(/\d{4}/);
  const categoryHint = (item?.genres || []).find((g) => g && g !== 'Books') || (item?.genres || [])[0] || '';
  return {
    title: item?.trackName || '',
    subtitle: '',
    authors: item?.artistName ? [item.artistName] : [],
    isbn13: '',
    isbn10: '',
    publisher: '',
    publicationYear: yearMatch ? Number(yearMatch[0]) : null,
    description: stripHtmlTags(item?.description || ''),
    totalPages: 0,
    categoryHint,
    subcategory: categoryHint,
    coverUrl,
    source: 'Apple Books'
  };
}

/**
 * Parallel Public Book Cover Search (Apple Books Store + Google Books).
 * Returns up to 5 deduplicated candidates with cover images. Zero Gemini quota used.
 */
async function searchBookCoversByTitle(title, author = '') {
  const query = [String(title || '').trim(), String(author || '').trim()].filter(Boolean).join(' ');
  if (!query || navigator.onLine === false) return [];

  const appleUrl = `https://itunes.apple.com/search?media=ebook&limit=4&term=${encodeURIComponent(query)}`;
  const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=4`;

  const [appleRes, gbRes] = await Promise.allSettled([
    fetchJsonWithTimeout(appleUrl, 3500),
    fetchJsonWithTimeout(gbUrl, 3500)
  ]);

  const appleItems =
    appleRes.status === 'fulfilled' && Array.isArray(appleRes.value?.results)
      ? appleRes.value.results.map(mapAppleBooksItem).filter((x) => x.coverUrl)
      : [];
  const gbItems =
    gbRes.status === 'fulfilled' && Array.isArray(gbRes.value?.items)
      ? gbRes.value.items
          .map((item) => ({ ...mapGoogleBooksVolume(item), source: 'Google Books' }))
          .filter((x) => x.coverUrl)
      : [];

  // Interleave Apple Books (high-res 600x600) and Google Books, deduplicating by URL or title+author
  const combined = [];
  const maxLen = Math.max(appleItems.length, gbItems.length);
  for (let i = 0; i < maxLen; i++) {
    if (appleItems[i]) combined.push(appleItems[i]);
    if (gbItems[i]) combined.push(gbItems[i]);
  }

  const seen = new Set();
  const deduped = [];
  for (const item of combined) {
    const key = `${item.coverUrl.toLowerCase()}|${item.title.toLowerCase().trim()}`;
    const titleKey = `${item.title.toLowerCase().trim()}|${(item.authors[0] || '').toLowerCase().trim()}`;
    if (seen.has(key) || (item.title && seen.has(titleKey))) continue;
    seen.add(key);
    if (item.title) seen.add(titleKey);
    deduped.push(item);
    if (deduped.length >= 5) break;
  }
  return deduped;
}

/**
 * Parallel Public Book API Lookup (Apple Books Store + Google Books + Open Library) with 3.5s timeout.
 * Strictly verifies exact ISBN match; NEVER calls Gemini API to guess book metadata by ISBN.
 */
async function lookupPublicBookApis({ isbn = '', query = '' } = {}) {
  const cleanIsbn = String(isbn || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  const cleanQuery = String(query || '').trim();
  if ((!cleanIsbn && !cleanQuery) || navigator.onLine === false) {
    return [];
  }

  if (cleanIsbn) {
    const appleUrl = `https://itunes.apple.com/lookup?isbn=${encodeURIComponent(cleanIsbn)}`;
    const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(cleanIsbn)}&maxResults=5`;
    const olUrl = `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(cleanIsbn)}&format=json&jscmd=data`;

    const [appleRes, gbRes, olRes] = await Promise.allSettled([
      fetchJsonWithTimeout(appleUrl, 3500),
      fetchJsonWithTimeout(gbUrl, 3500),
      fetchJsonWithTimeout(olUrl, 3500)
    ]);

    let appleMatch = null;
    if (appleRes.status === 'fulfilled' && Array.isArray(appleRes.value?.results) && appleRes.value.results.length > 0) {
      const mapped = mapAppleBooksItem(appleRes.value.results[0]);
      if (mapped.title) {
        appleMatch = {
          ...mapped,
          isbn13: cleanIsbn.length === 13 ? cleanIsbn : '',
          isbn10: cleanIsbn.length === 10 ? cleanIsbn : ''
        };
      }
    }

    let gbMatch = null;
    if (gbRes.status === 'fulfilled' && Array.isArray(gbRes.value?.items)) {
      const mapped = gbRes.value.items.map(mapGoogleBooksVolume);
      gbMatch = mapped.find((m) => m.isbn13 === cleanIsbn || m.isbn10 === cleanIsbn) || null;
    }

    let olMatch = null;
    if (olRes.status === 'fulfilled' && olRes.value) {
      const entry = olRes.value[`ISBN:${cleanIsbn}`];
      if (entry && entry.title) {
        const yearMatch = String(entry.publish_date || '').match(/\d{4}/);
        const rawCover = entry.cover?.large || entry.cover?.medium || entry.cover?.small || '';
        const coverUrl = rawCover ? rawCover.replace(/^http:\/\//i, 'https://') : '';
        const catHint = (entry.subjects || [])[0]?.name || '';
        olMatch = {
          title: entry.title || '',
          subtitle: entry.subtitle || '',
          authors: (entry.authors || []).map((a) => a.name).filter(Boolean),
          isbn13: cleanIsbn.length === 13 ? cleanIsbn : (entry.identifiers?.isbn_13 || [])[0] || '',
          isbn10: cleanIsbn.length === 10 ? cleanIsbn : (entry.identifiers?.isbn_10 || [])[0] || '',
          publisher: (entry.publishers || [])[0]?.name || '',
          publicationYear: yearMatch ? Number(yearMatch[0]) : null,
          description: typeof entry.notes === 'string' ? entry.notes : (entry.excerpts?.[0]?.text || ''),
          totalPages: Number(entry.number_of_pages) || 0,
          categoryHint: catHint,
          subcategory: catHint,
          coverUrl
        };
      }
    }

    if (appleMatch || gbMatch || olMatch) {
      // Smart Metadata Merging:
      // - Prioritize Apple Books 600x600 high-res cover (falling back to Google Books, then Open Library)
      // - Prioritize Google Books pageCount & publisher
      // - Fill Title, Author, Category, Synopsis from whichever source provides complete data
      return [
        {
          title: appleMatch?.title || gbMatch?.title || olMatch?.title || '',
          subtitle: gbMatch?.subtitle || olMatch?.subtitle || '',
          authors:
            (appleMatch?.authors?.length && appleMatch.authors) ||
            (gbMatch?.authors?.length && gbMatch.authors) ||
            olMatch?.authors ||
            [],
          isbn13: gbMatch?.isbn13 || olMatch?.isbn13 || appleMatch?.isbn13 || (cleanIsbn.length === 13 ? cleanIsbn : ''),
          isbn10: gbMatch?.isbn10 || olMatch?.isbn10 || appleMatch?.isbn10 || (cleanIsbn.length === 10 ? cleanIsbn : ''),
          publisher: gbMatch?.publisher || olMatch?.publisher || '',
          publicationYear: gbMatch?.publicationYear || appleMatch?.publicationYear || olMatch?.publicationYear || null,
          totalPages: gbMatch?.totalPages || olMatch?.totalPages || 0,
          description: appleMatch?.description || gbMatch?.description || olMatch?.description || '',
          categoryHint: appleMatch?.categoryHint || gbMatch?.categoryHint || olMatch?.categoryHint || '',
          subcategory: appleMatch?.subcategory || gbMatch?.subcategory || olMatch?.subcategory || '',
          coverUrl: appleMatch?.coverUrl || gbMatch?.coverUrl || olMatch?.coverUrl || ''
        }
      ];
    }
    return [];
  }

  // Keyword search (Title / Author) via Apple Books + Google Books + Open Library in parallel
  const appleUrl = `https://itunes.apple.com/search?media=ebook&limit=4&term=${encodeURIComponent(cleanQuery)}`;
  const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(cleanQuery)}&maxResults=5`;
  const olUrl = `https://openlibrary.org/search.json?q=${encodeURIComponent(cleanQuery)}&limit=5`;
  const [appleRes, gbRes, olRes] = await Promise.allSettled([
    fetchJsonWithTimeout(appleUrl, 3500),
    fetchJsonWithTimeout(gbUrl, 3500),
    fetchJsonWithTimeout(olUrl, 3500)
  ]);

  const results = [];
  if (appleRes.status === 'fulfilled' && Array.isArray(appleRes.value?.results)) {
    results.push(...appleRes.value.results.map(mapAppleBooksItem));
  }
  if (gbRes.status === 'fulfilled' && Array.isArray(gbRes.value?.items)) {
    results.push(...gbRes.value.items.map(mapGoogleBooksVolume));
  }
  if (results.length > 0) return results.slice(0, 6);

  if (olRes.status === 'fulfilled' && Array.isArray(olRes.value?.docs) && olRes.value.docs.length > 0) {
    return olRes.value.docs.map((doc) => ({
      title: doc.title || '',
      subtitle: doc.subtitle || '',
      authors: doc.author_name || [],
      isbn13: (doc.isbn || []).find((x) => x.length === 13) || '',
      isbn10: (doc.isbn || []).find((x) => x.length === 10) || '',
      publisher: (doc.publisher || [])[0] || '',
      publicationYear: doc.first_publish_year || null,
      description: '',
      totalPages: Number(doc.number_of_pages_median) || 0,
      categoryHint: (doc.subject || [])[0] || '',
      subcategory: (doc.subject || [])[0] || '',
      coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : ''
    }));
  }
  return [];
}

async function openBookFormModal({ book = null, prefill = {} } = {}) {
  const [categories, locations, platforms] = await Promise.all([
    getMainCategories(),
    getAvailableLocations(),
    getAvailablePlatforms()
  ]);
  const lang = getLang();
  const data = book || prefill;
  let uploadedImageId = data.coverImageId || null;
  let pendingCompressedCover = data.pendingCompressedCover || null;
  let pendingExternalCoverUrl = data.externalCoverUrl || '';
  const initialCoverUrl =
    pendingCompressedCover?.dataUrl ||
    (uploadedImageId ? await getFullCoverUrl(uploadedImageId) : null) ||
    pendingExternalCoverUrl ||
    null;

  openModal(
    book ? t('library.editBook') : t('addMenu.manualEntry'),
    `
      <form id="book-form" class="stack-md">
        ${data.needsReview ? `<div class="notice-box">⚠️ ${esc(t('ai.lowConfidence'))}</div>` : ''}
        <div id="book-form-notice-slot">
          ${
            data.isbnNotFoundNotice
              ? `<div class="notice-box">💡 ${esc(
                  lang === 'zh-HK'
                    ? '公開資料庫暫無此港台書目，建議直接點擊上方「更換／上傳封面圖片」拍攝書本封面，由 AI 視覺讀取書名與作者（或使用語音輸入）。'
                    : 'This book was not found in public databases. Tap "Replace / Upload Cover Image" to scan the cover with AI, or use voice/manual input.'
                )}</div>`
              : ''
          }
        </div>
        <div class="field">
          <label>${esc(t('book.cover'))}</label>
          <div style="display:flex;align-items:center;gap:12px;">
            <div class="book-cover-box" id="book-form-cover-preview" style="width:68px;border-radius:8px;flex-shrink:0;">
              ${
                initialCoverUrl
                  ? `<img src="${initialCoverUrl}" alt="${esc(data.title || 'Cover')}" />`
                  : renderCoverPlaceholder(data.title || 'Book', '', true)
              }
            </div>
            <div class="stack-sm" style="flex:1;">
              <div class="row-wrap">
                <label class="btn btn-secondary btn-sm" for="book-cover-input" style="cursor:pointer;">
                  📷 ${lang === 'zh-HK' ? '更換／上傳封面圖片' : 'Replace / Upload Cover Image'}
                </label>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-bf-rotate" ${initialCoverUrl ? '' : 'hidden'}>
                  🔄 ${lang === 'zh-HK' ? '旋轉 90°' : 'Rotate 90°'}
                </button>
              </div>
              <input class="sr-only" type="file" id="book-cover-input" accept="image/*" />
              <span style="font-size:0.75rem;color:var(--text-muted);">${lang === 'zh-HK' ? '自動壓縮至長邊 800px（JPEG 0.7）並存入本機' : 'Auto-compressed (max 800px, JPEG 0.7) & saved locally'}</span>
            </div>
          </div>
          <div id="bf-cover-candidates-wrap" hidden style="margin-top:8px;">
            <div id="bf-cover-candidates-label" style="font-size:0.74rem;color:var(--text-muted);margin-bottom:4px;"></div>
            <div id="bf-cover-candidates" style="display:flex;flex-direction:row;gap:8px;overflow-x:auto;padding:4px 2px;-webkit-overflow-scrolling:touch;"></div>
          </div>
        </div>
        <div class="field">
          <label>${esc(t('book.title'))} *</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="input" id="bf-title" name="title" value="${esc(data.title || '')}" placeholder="${esc(lang === 'zh-HK' ? '請輸入完整書名...' : 'Enter full book title...')}" style="flex:1;min-width:0;" required />
            <button type="button" class="btn btn-secondary btn-sm" id="btn-find-cover" style="white-space:nowrap;flex-shrink:0;min-height:42px;">
              🖼️ ${lang === 'zh-HK' ? '搜尋封面' : 'Find Cover'}
            </button>
          </div>
          <div style="font-size:0.75rem;color:var(--text-muted);line-height:1.4;margin-top:4px;">${lang === 'zh-HK' ? '💡 小貼士：點選輸入框後，可按鍵盤右下角 🎙️ 進行語音輸入' : '💡 Tip: Tap the input box and press 🎙️ on your keyboard for voice dictation'}</div>
          <div id="bf-title-suggestions"></div>
          <div class="row-wrap" style="margin-top:4px;">
            <button type="button" class="btn btn-brass btn-sm" id="btn-online-autofill">
              🔍 ${lang === 'zh-HK' ? '網上搜尋資料（Auto-Fill）' : 'Search Online (Auto-Fill)'}
            </button>
          </div>
          <div id="online-search-results" class="stack-sm" style="margin-top:6px;"></div>
        </div>
        <div class="field">
          <label>${esc(t('book.subtitle'))}</label>
          <input class="input" id="bf-subtitle" name="subtitle" value="${esc(data.subtitle || '')}" />
        </div>
        <div class="field">
          <label>${esc(t('book.authors'))}</label>
          <input class="input" id="bf-authors" name="authors" value="${esc(Array.isArray(data.authors) ? data.authors.join(', ') : (data.authors || ''))}" />
        </div>
        <div style="display:grid;grid-template-columns:1.45fr 1fr;gap:10px;">
          <div class="field">
            <label>${esc(t('book.isbn13'))}</label>
            <div style="display:flex;gap:4px;align-items:center;">
              <input class="input" id="bf-isbn13" name="isbn13" inputmode="numeric" value="${esc(data.isbn13 || '')}" style="flex:1;padding:8px 8px;font-size:0.84rem;font-variant-numeric:tabular-nums;letter-spacing:-0.02em;" />
              <button type="button" class="btn-icon" id="btn-bf-scan-isbn" style="min-width:38px;width:38px;min-height:42px;" title="${lang === 'zh-HK' ? '掃描 ISBN 條碼' : 'Scan ISBN Barcode'}" aria-label="${lang === 'zh-HK' ? '掃描 ISBN 條碼' : 'Scan ISBN Barcode'}">📷</button>
            </div>
          </div>
          <div class="field">
            <label>${esc(t('book.isbn10'))}</label>
            <input class="input" id="bf-isbn10" name="isbn10" value="${esc(data.isbn10 || '')}" style="padding:8px 8px;font-size:0.84rem;font-variant-numeric:tabular-nums;" />
          </div>
        </div>
        <div id="bf-scanner-wrap" class="wood-panel stack-sm" style="padding:10px;" hidden>
          <div class="row-between">
            <span style="font-size:0.82rem;color:var(--brass-bright);">📷 ${esc(t('barcode.scanning'))}</span>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-bf-stop-scan" style="min-height:32px;padding:2px 10px;">✕</button>
          </div>
          <div style="position:relative;border-radius:8px;overflow:hidden;background:#000;">
            <video id="bf-isbn-video" playsinline muted style="width:100%;max-height:200px;display:block;object-fit:cover;"></video>
            <div aria-hidden="true" style="position:absolute;left:12%;top:30%;width:76%;height:40%;border:2px solid var(--brass-bright);border-radius:8px;box-shadow:0 0 0 9999px rgba(0,0,0,0.42);pointer-events:none;"></div>
          </div>
        </div>
        <div id="bf-scanner-status"></div>
        <div class="grid-2">
          <div class="field">
            <label>${esc(t('book.publisher'))}</label>
            <input class="input" id="bf-publisher" name="publisher" value="${esc(data.publisher || '')}" />
          </div>
          <div class="field">
            <label>${esc(t('book.pubYear'))}</label>
            <input class="input" id="bf-pubYear" type="number" inputmode="numeric" name="publicationYear" value="${esc(data.publicationYear || '')}" />
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>${esc(t('book.category'))}</label>
            <select class="select" id="bf-categoryId" name="categoryId">
              ${categories
                .map(
                  (c) => `<option value="${esc(c.id)}" ${(data.categoryId || 'cat-unclassified') === c.id ? 'selected' : ''}>${esc(getCategoryLabel(c, lang))}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>${esc(t('book.subcategory'))}</label>
            <input class="input" id="bf-subcategory" name="subcategory" value="${esc(data.subcategory || '')}" />
          </div>
        </div>
        <div class="field">
          <label>${esc(t('book.description'))}</label>
          <textarea class="textarea" id="bf-description" name="description">${esc(data.description || '')}</textarea>
        </div>

        ${
          !book
            ? `
          <hr style="border:none;border-top:1px solid var(--border-brass);width:100%;" />
          <div class="grid-2">
            <div class="field">
              <label>${esc(t('book.format'))}</label>
              <select class="select" name="copyFormat" id="book-copy-format">
                <option value="physical">${esc(t('book.physical'))}</option>
                <option value="digital">${esc(t('book.digital'))}</option>
              </select>
            </div>
            <div class="field">
              <label>${esc(t('book.status'))}</label>
              <select class="select" name="copyStatus">
                <option value="unread">${esc(t('book.unread'))}</option>
                <option value="reading">${esc(t('book.reading'))}</option>
                <option value="completed">${esc(t('book.completed'))}</option>
              </select>
            </div>
          </div>
          <div class="field" id="bf-location-wrap">
            <label>${esc(t('book.location'))}</label>
            <select class="select" name="copyLocation">
              ${locations.map((l) => `<option value="${esc(l)}">${esc(getLocationLabel(l, lang))}</option>`).join('')}
            </select>
          </div>
          <div class="field" id="bf-platform-wrap" hidden>
            <label>${esc(t('book.platform'))}</label>
            <select class="select" name="copyPlatform">
              ${platforms.map((p) => `<option value="${esc(p)}">${esc(getPlatformLabel(p, lang))}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>${esc(t('book.totalPages'))}</label>
            <input class="input" id="bf-totalPages" type="number" inputmode="numeric" min="0" name="copyTotalPages" value="${Number(data.totalPages) || 0}" />
          </div>
        `
            : ''
        }

        <div class="row-between">
          <button type="button" class="btn btn-secondary" id="btn-cancel-book">${esc(t('app.cancel'))}</button>
          <button type="submit" class="btn btn-brass">${esc(t('app.save'))}</button>
        </div>
      </form>
    `,
    (body) => {
      body.querySelector('#btn-cancel-book')?.addEventListener('click', closeModal);

      // Auto-clear default '0' on focus and restore '0' on blur if left empty
      const totalPagesInput = body.querySelector('#bf-totalPages');
      if (totalPagesInput) {
        totalPagesInput.addEventListener('focus', () => {
          if (totalPagesInput.value.trim() === '0') totalPagesInput.value = '';
        });
        totalPagesInput.addEventListener('blur', () => {
          if (totalPagesInput.value.trim() === '') totalPagesInput.value = '0';
        });
      }

      // Non-destructive Title Conflict Resolution UI
      const titleInput = body.querySelector('#bf-title');
      const titleSugBox = body.querySelector('#bf-title-suggestions');
      const titleOptions = []; // Array of unique candidate titles

      const renderTitleSuggestions = () => {
        if (!titleSugBox) return;
        const currentVal = (titleInput?.value || '').trim();
        const others = titleOptions.filter((opt) => opt && opt !== currentVal);
        if (!others.length) {
          titleSugBox.innerHTML = '';
          return;
        }
        titleSugBox.innerHTML = `
          <div class="wood-panel stack-sm" style="padding:10px 12px;margin-top:6px;border-color:var(--brass-gold);">
            <div class="row-between">
              <span style="font-size:0.78rem;color:var(--brass-bright);font-weight:600;">
                💡 ${lang === 'zh-HK' ? 'ISBN 資料庫書名建議（點擊一鍵切換）：' : 'ISBN Title Suggestions (tap to switch):'}
              </span>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-dismiss-title-sug" style="min-height:26px;padding:0 8px;font-size:0.75rem;" aria-label="Dismiss">✕</button>
            </div>
            <div class="row-wrap">
              ${others
                .map(
                  (cand, idx) => `
                <button type="button" class="chip chip-amber" data-use-title-idx="${idx}" style="cursor:pointer;font-size:0.8rem;padding:5px 10px;">
                  「${esc(cand)}」 ${lang === 'zh-HK' ? '採用' : 'Use'}
                </button>`
                )
                .join('')}
            </div>
          </div>
        `;

        titleSugBox.querySelector('#btn-dismiss-title-sug')?.addEventListener('click', () => {
          titleOptions.length = 0;
          titleSugBox.innerHTML = '';
        });

        titleSugBox.querySelectorAll('[data-use-title-idx]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const chosen = others[Number(btn.dataset.useTitleIdx)];
            if (!chosen || !titleInput) return;
            const prev = titleInput.value.trim();
            if (prev && !titleOptions.includes(prev)) titleOptions.push(prev);
            titleInput.value = chosen;
            renderTitleSuggestions();
          });
        });
      };

      const applyTitleNonDestructive = (newTitles) => {
        const list = (Array.isArray(newTitles) ? newTitles : [newTitles])
          .map((s) => String(s || '').trim())
          .filter(Boolean);
        if (!list.length || !titleInput) return;

        const existing = titleInput.value.trim();
        if (!existing) {
          titleInput.value = list[0];
          for (const alt of list.slice(1)) {
            if (!titleOptions.includes(alt)) titleOptions.push(alt);
          }
          if (titleOptions.length > 0 && !titleOptions.includes(list[0])) {
            titleOptions.unshift(list[0]);
          }
          renderTitleSuggestions();
          return;
        }

        // Preserve existing title and offer different ISBN titles as one-tap suggestions
        let addedAny = false;
        if (!titleOptions.includes(existing)) titleOptions.push(existing);
        for (const cand of list) {
          if (cand !== existing && !titleOptions.includes(cand)) {
            titleOptions.push(cand);
            addedAny = true;
          }
        }
        if (addedAny) {
          renderTitleSuggestions();
        }
      };

      // Inline ISBN-13 Barcode Scanner inside Book Form
      const isbn13ToIsbn10 = (isbn13) => {
        const clean = String(isbn13 || '').replace(/[^0-9]/g, '');
        if (clean.length !== 13 || !clean.startsWith('978')) return '';
        const core = clean.slice(3, 12);
        let sum = 0;
        for (let i = 0; i < 9; i++) sum += Number(core[i]) * (10 - i);
        const rem = (11 - (sum % 11)) % 11;
        return core + (rem === 10 ? 'X' : String(rem));
      };

      const scannerWrap = body.querySelector('#bf-scanner-wrap');
      const scannerVideo = body.querySelector('#bf-isbn-video');
      const scannerStatus = body.querySelector('#bf-scanner-status');

      const stopInlineScanner = () => {
        if (activeBarcodeStop) {
          activeBarcodeStop();
          activeBarcodeStop = null;
        }
        if (scannerWrap) scannerWrap.hidden = true;
      };

      body.querySelector('#btn-bf-stop-scan')?.addEventListener('click', stopInlineScanner);

      body.querySelector('#btn-bf-scan-isbn')?.addEventListener('click', async () => {
        if (scannerWrap && !scannerWrap.hidden) {
          stopInlineScanner();
          return;
        }
        if (scannerStatus) scannerStatus.innerHTML = '';
        if (scannerWrap) scannerWrap.hidden = false;
        activeBarcodeStop = await startIsbnScanner(
          scannerVideo,
          async (scannedIsbn) => {
            stopInlineScanner();
            const clean = String(scannedIsbn || '').replace(/[^0-9Xx]/g, '').toUpperCase();
            if (clean.length === 13) {
              body.querySelector('#bf-isbn13').value = clean;
              const converted10 = isbn13ToIsbn10(clean);
              if (converted10 && !body.querySelector('#bf-isbn10').value.trim()) {
                body.querySelector('#bf-isbn10').value = converted10;
              }
            } else if (clean.length === 10) {
              body.querySelector('#bf-isbn10').value = clean;
            }
            showToast(t('barcode.detected', { isbn: clean }), 'success');

            // Auto-fill remaining blank fields from public book APIs if online
            if (navigator.onLine !== false) {
              if (scannerStatus) {
                scannerStatus.innerHTML = `<div class="notice-box">🔍 ${esc(lang === 'zh-HK' ? '正在查詢此 ISBN 書籍資料…' : 'Looking up book details for ISBN…')}</div>`;
              }
              const matches = await lookupPublicBookApis({ isbn: clean });
              const found = matches[0] || null;
              if (found) {
                applyTitleNonDestructive(matches.map((m) => m.title));
                const fillIfEmpty = (sel, val) => {
                  const el = body.querySelector(sel);
                  if (el && val && !String(el.value || '').trim()) el.value = val;
                };
                fillIfEmpty('#bf-subtitle', found.subtitle);
                fillIfEmpty('#bf-authors', (found.authors || []).join(', '));
                fillIfEmpty('#bf-isbn10', found.isbn10);
                fillIfEmpty('#bf-publisher', found.publisher);
                fillIfEmpty('#bf-pubYear', found.publicationYear ? String(found.publicationYear) : '');
                fillIfEmpty('#bf-description', found.description);
                if (found.totalPages && totalPagesInput && (!totalPagesInput.value || totalPagesInput.value === '0')) {
                  totalPagesInput.value = String(found.totalPages);
                }
                if (found.categoryHint) {
                  const catSel = body.querySelector('#bf-categoryId');
                  if (catSel && catSel.value === 'cat-unclassified') {
                    const catId = await findCategoryByCodeOrName(found.categoryHint);
                    if (catId) catSel.value = catId;
                  }
                  fillIfEmpty('#bf-subcategory', found.subcategory);
                }
                if (found.coverUrl && !pendingCompressedCover && !uploadedImageId) {
                  try {
                    const imgRes = await fetch(found.coverUrl);
                    if (imgRes.ok) {
                      const blob = await imgRes.blob();
                      pendingCompressedCover = await compressCoverImage(blob);
                      const previewBox = body.querySelector('#book-form-cover-preview');
                      if (previewBox && pendingCompressedCover.dataUrl) {
                        previewBox.innerHTML = `<img src="${pendingCompressedCover.dataUrl}" alt="Cover preview" />`;
                      }
                    }
                  } catch {
                    // Non-fatal
                  }
                }
                if (scannerStatus) scannerStatus.innerHTML = '';
                showToast(lang === 'zh-HK' ? '已自動補全書籍資料！' : 'Book details auto-filled!', 'success');
              } else if (scannerStatus) {
                scannerStatus.innerHTML = '';
              }
            }
          },
          (err) => {
            stopInlineScanner();
            if (scannerStatus) {
              scannerStatus.innerHTML = `<div class="notice-box danger">${esc(
                lang === 'zh-HK'
                  ? '無法開啟相機掃描（請確認已允許相機權限，或直接手動輸入 ISBN）。'
                  : 'Camera unavailable or permission denied. You can still type the ISBN manually.'
              )} (${esc(err?.message || 'Camera error')})</div>`;
            }
          }
        );
      });

      // Toggle physical location vs digital platform
      const formatSelect = body.querySelector('#book-copy-format');
      const locWrap = body.querySelector('#bf-location-wrap');
      const platWrap = body.querySelector('#bf-platform-wrap');
      const syncFormatFields = () => {
        if (!formatSelect) return;
        const isDigital = formatSelect.value === 'digital';
        if (locWrap) locWrap.hidden = isDigital;
        if (platWrap) platWrap.hidden = !isDigital;
      };
      formatSelect?.addEventListener('change', syncFormatFields);
      syncFormatFields();

      // Online Book Auto-Fill (Parallel Public APIs: Google Books + Open Library)
      body.querySelector('#btn-online-autofill')?.addEventListener('click', async () => {
        const titleVal = body.querySelector('#bf-title').value.trim();
        const authorVal = body.querySelector('#bf-authors').value.trim();
        const isbnVal = (body.querySelector('#bf-isbn13').value || body.querySelector('#bf-isbn10').value || '').trim();
        const q = [titleVal, authorVal].filter(Boolean).join(' ');
        if (!q && !isbnVal) {
          showToast(lang === 'zh-HK' ? '請先輸入書名、作者或 ISBN' : 'Enter a title, author, or ISBN first', 'info');
          return;
        }
        if (navigator.onLine === false) {
          showToast(lang === 'zh-HK' ? '離線狀態下無法進行網上搜尋' : 'Offline — online search unavailable', 'error');
          return;
        }
        const noticeSlot = body.querySelector('#book-form-notice-slot');
        const resultsBox = body.querySelector('#online-search-results');
        resultsBox.innerHTML = `<div class="notice-box">🔍 ${esc(lang === 'zh-HK' ? '正在並行搜尋公開書庫（Google Books / Open Library）...' : 'Searching public book databases...')}</div>`;
        const matches = await lookupPublicBookApis({ isbn: isbnVal, query: q });
        if (!matches.length) {
          resultsBox.innerHTML = '';
          if (noticeSlot) {
            noticeSlot.innerHTML = `<div class="notice-box">💡 ${esc(
              lang === 'zh-HK'
                ? '公開資料庫暫無此港台書目，建議直接點擊上方「更換／上傳封面圖片」拍攝書本封面，由 AI 視覺讀取書名與作者（或使用語音輸入）。'
                : 'This book was not found in public databases. Tap "Replace / Upload Cover Image" to scan the cover with AI, or use voice/manual input.'
            )}</div>`;
          }
          return;
        }
        if (noticeSlot) noticeSlot.innerHTML = '';
        resultsBox.innerHTML = matches
          .map(
            (m, idx) => `
          <button type="button" class="parchment-card" data-autofill-idx="${idx}" style="padding:10px;text-align:left;cursor:pointer;display:flex;gap:10px;align-items:center;">
            ${m.coverUrl ? `<img src="${esc(m.coverUrl)}" alt="" style="width:40px;height:60px;object-fit:cover;border-radius:4px;flex-shrink:0;" />` : ''}
            <div style="min-width:0;flex:1;">
              <div style="font-weight:700;font-size:0.9rem;">${esc(m.title)}</div>
              <div class="muted" style="font-size:0.78rem;">${esc(m.authors.join(', ') || '—')} ${m.publisher ? `· ${esc(m.publisher)}` : ''} ${m.publicationYear ? `(${m.publicationYear})` : ''}</div>
            </div>
          </button>`
          )
          .join('');

        resultsBox.querySelectorAll('[data-autofill-idx]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const m = matches[Number(btn.dataset.autofillIdx)];
            if (!m) return;
            if (m.title) applyTitleNonDestructive(m.title);
            if (m.subtitle) body.querySelector('#bf-subtitle').value = m.subtitle;
            if (m.authors.length) body.querySelector('#bf-authors').value = m.authors.join(', ');
            if (m.isbn13) body.querySelector('#bf-isbn13').value = m.isbn13;
            if (m.isbn10) body.querySelector('#bf-isbn10').value = m.isbn10;
            if (m.publisher) body.querySelector('#bf-publisher').value = m.publisher;
            if (m.publicationYear) body.querySelector('#bf-pubYear').value = m.publicationYear;
            if (m.description) body.querySelector('#bf-description').value = m.description;
            if (m.totalPages && body.querySelector('#bf-totalPages')) {
              body.querySelector('#bf-totalPages').value = m.totalPages;
            }
            if (m.categoryHint) {
              const catId = await findCategoryByCodeOrName(m.categoryHint);
              if (catId) body.querySelector('#bf-categoryId').value = catId;
              if (m.subcategory) body.querySelector('#bf-subcategory').value = m.subcategory;
            }
            if (m.coverUrl) {
              try {
                const imgRes = await fetch(m.coverUrl);
                if (imgRes.ok) {
                  const blob = await imgRes.blob();
                  pendingCompressedCover = await compressCoverImage(blob);
                  const previewBox = body.querySelector('#book-form-cover-preview');
                  if (previewBox && pendingCompressedCover.dataUrl) {
                    previewBox.innerHTML = `<img src="${pendingCompressedCover.dataUrl}" alt="Cover preview" />`;
                  }
                }
              } catch {
                // Smooth fallback: keep blank cover if CORS blocks download
              }
            }
            resultsBox.innerHTML = '';
            showToast(lang === 'zh-HK' ? '已自動填入書籍資料！' : 'Book details auto-filled!', 'success');
          });
        });
      });

      const coverCandWrap = body.querySelector('#bf-cover-candidates-wrap');
      const coverCandLabel = body.querySelector('#bf-cover-candidates-label');
      const coverCandRow = body.querySelector('#bf-cover-candidates');
      const findCoverBtn = body.querySelector('#btn-find-cover');
      const titleInputEl = body.querySelector('#bf-title');

      const runCoverSearch = async ({ isAuto = false } = {}) => {
        const titleVal = (titleInputEl?.value || '').trim();
        const authorVal = (body.querySelector('#bf-authors')?.value || '').trim();
        if (!titleVal) {
          if (!isAuto) showToast(lang === 'zh-HK' ? '請先輸入書名' : 'Enter a book title first', 'info');
          return;
        }
        if (navigator.onLine === false) {
          if (!isAuto) showToast(t('ai.offlineMsg'), 'error');
          return;
        }
        if (findCoverBtn) findCoverBtn.disabled = true;
        if (coverCandWrap) coverCandWrap.hidden = false;
        if (coverCandLabel) {
          coverCandLabel.textContent =
            lang === 'zh-HK'
              ? '正在同時搜尋 Apple Books 與 Google Books 封面…'
              : 'Searching Apple Books & Google Books for covers…';
        }
        if (coverCandRow) coverCandRow.innerHTML = '';

        try {
          const candidates = await searchBookCoversByTitle(titleVal, authorVal);
          if (!candidates.length) {
            if (isAuto) {
              if (coverCandWrap) coverCandWrap.hidden = true;
            } else if (coverCandLabel) {
              coverCandLabel.textContent =
                lang === 'zh-HK' ? '未找到相關封面，請嘗試更精確的書名或手動上傳。' : 'No matching covers found. Try a more specific title or upload manually.';
            }
            return;
          }
          if (coverCandLabel) {
            coverCandLabel.textContent =
              lang === 'zh-HK'
                ? `點擊選擇封面（共 ${candidates.length} 個候選，來自 Apple Books / Google Books）：`
                : `Tap a cover to select (${candidates.length} found from Apple Books / Google Books):`;
          }
          if (coverCandRow) {
            coverCandRow.innerHTML = candidates
              .map(
                (c, idx) => `
              <button type="button" data-cover-cand-idx="${idx}" title="${esc(`${c.title} (${c.source})`)}"
                style="flex:0 0 auto;width:64px;padding:3px;border-radius:8px;border:1px solid var(--border-brass);background:rgba(27,20,16,0.7);cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:3px;">
                <img src="${esc(c.coverUrl)}" alt="${esc(c.title)}" style="width:56px;height:82px;object-fit:cover;border-radius:5px;display:block;" />
                <span style="font-size:0.62rem;color:var(--text-muted);max-width:58px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.source === 'Apple Books' ? 'Apple' : 'Google')}</span>
              </button>`
              )
              .join('');

            coverCandRow.querySelectorAll('[data-cover-cand-idx]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const cand = candidates[Number(btn.dataset.coverCandIdx)];
                if (!cand) return;
                const previewBox = body.querySelector('#book-form-cover-preview');
                // Try fetching and compressing into IndexedDB (~100-200KB); fallback to direct HTTPS URL if CORS blocks
                let compressedOk = false;
                try {
                  const imgRes = await fetch(cand.coverUrl);
                  if (imgRes.ok) {
                    const blob = await imgRes.blob();
                    pendingCompressedCover = await compressCoverImage(blob);
                    pendingExternalCoverUrl = '';
                    compressedOk = true;
                    if (previewBox && pendingCompressedCover.dataUrl) {
                      previewBox.innerHTML = `<img src="${pendingCompressedCover.dataUrl}" alt="Cover preview" />`;
                    }
                    if (bfRotateBtn) bfRotateBtn.hidden = false;
                  }
                } catch {
                  // CORS blocked fetch/canvas — fallback to direct HTTPS URL
                }
                if (!compressedOk) {
                  pendingCompressedCover = null;
                  uploadedImageId = null;
                  pendingExternalCoverUrl = cand.coverUrl;
                  if (previewBox) {
                    previewBox.innerHTML = `<img src="${esc(cand.coverUrl)}" alt="Cover preview" />`;
                  }
                }

                // Fill any currently empty metadata fields from the matched candidate
                const authorsEl = body.querySelector('#bf-authors');
                if (authorsEl && !authorsEl.value.trim() && cand.authors?.length) {
                  authorsEl.value = cand.authors.join(', ');
                }
                const pubEl = body.querySelector('#bf-publisher');
                if (pubEl && !pubEl.value.trim() && cand.publisher) {
                  pubEl.value = cand.publisher;
                }
                const pagesEl = body.querySelector('#bf-totalPages');
                if (pagesEl && (!pagesEl.value.trim() || pagesEl.value.trim() === '0') && cand.totalPages) {
                  pagesEl.value = cand.totalPages;
                }
                const descEl = body.querySelector('#bf-description');
                if (descEl && !descEl.value.trim() && cand.description) {
                  descEl.value = cand.description;
                }
                const catSel = body.querySelector('#bf-categoryId');
                if (catSel && cand.categoryHint) {
                  const catId = await findCategoryByCodeOrName(cand.categoryHint);
                  if (catId && (!catSel.value || catSel.value === 'cat_unclassified')) {
                    catSel.value = catId;
                  }
                }
                const subEl = body.querySelector('#bf-subcategory');
                if (subEl && !subEl.value.trim() && cand.subcategory) {
                  subEl.value = cand.subcategory;
                }

                showToast(
                  lang === 'zh-HK'
                    ? `已套用 ${cand.source} 封面${compressedOk ? '並壓縮' : ''}`
                    : `Applied ${cand.source} cover${compressedOk ? ' (compressed)' : ''}`,
                  'success'
                );
              });
            });
          }
        } finally {
          if (findCoverBtn) findCoverBtn.disabled = false;
        }
      };

      findCoverBtn?.addEventListener('click', () => runCoverSearch({ isAuto: false }));

      let coverDebounceTimer = null;
      titleInputEl?.addEventListener('input', () => {
        clearTimeout(coverDebounceTimer);
        if (pendingCompressedCover || uploadedImageId || pendingExternalCoverUrl) return;
        const val = titleInputEl.value.trim();
        if (val.length < 2) return;
        coverDebounceTimer = setTimeout(() => {
          if (!pendingCompressedCover && !uploadedImageId && !pendingExternalCoverUrl) {
            runCoverSearch({ isAuto: true });
          }
        }, 800);
      });

      const bfRotateBtn = body.querySelector('#btn-bf-rotate');
      bfRotateBtn?.addEventListener('click', async () => {
        try {
          let sourceToRotate = pendingCompressedCover;
          if (!sourceToRotate && uploadedImageId) {
            sourceToRotate = await getImageRecord(uploadedImageId);
          }
          if (!sourceToRotate) return;
          pendingCompressedCover = await rotateCompressedImage90(sourceToRotate);
          pendingExternalCoverUrl = '';
          const previewBox = body.querySelector('#book-form-cover-preview');
          if (previewBox && pendingCompressedCover.dataUrl) {
            previewBox.innerHTML = `<img src="${pendingCompressedCover.dataUrl}" alt="Cover preview" />`;
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      body.querySelector('#book-cover-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          pendingCompressedCover = await compressCoverImage(file);
          pendingExternalCoverUrl = '';
          const previewBox = body.querySelector('#book-form-cover-preview');
          if (previewBox && pendingCompressedCover.dataUrl) {
            previewBox.innerHTML = `<img src="${pendingCompressedCover.dataUrl}" alt="Cover preview" />`;
          }
          if (bfRotateBtn) bfRotateBtn.hidden = false;
          showToast(lang === 'zh-HK' ? '封面已壓縮（按儲存後寫入本機）' : 'Cover compressed (will save on submit)', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      body.querySelector('#book-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);

        try {
          // Only write cover image to IndexedDB when the user actually clicks Save
          if (pendingCompressedCover) {
            const savedImg = await saveCompressedBookImage(pendingCompressedCover, book?.id || null);
            uploadedImageId = savedImg.id;
            pendingCompressedCover = null;
            pendingExternalCoverUrl = '';
          }

          const bookPayload = {
            title: fd.get('title'),
            subtitle: fd.get('subtitle'),
            authors: fd.get('authors'),
            isbn13: fd.get('isbn13'),
            isbn10: fd.get('isbn10'),
            publisher: fd.get('publisher'),
            publicationYear: fd.get('publicationYear'),
            categoryId: fd.get('categoryId'),
            subcategory: fd.get('subcategory'),
            description: fd.get('description'),
            coverImageId: uploadedImageId,
            externalCoverUrl: pendingExternalCoverUrl || (uploadedImageId ? '' : book?.externalCoverUrl || ''),
            aiConfidence: data.confidence ?? book?.aiConfidence ?? null,
            needsReview: false
          };

          if (book) {
            await updateBook(book.id, bookPayload);
            if (uploadedImageId) await linkImageToBook(uploadedImageId, book.id);
          } else {
            const copyFormat = fd.get('copyFormat');
            const copyPlatform = fd.get('copyPlatform');
            const { book: created } = await createBookWithCopy(bookPayload, {
              format: copyFormat,
              status: fd.get('copyStatus'),
              location: fd.get('copyLocation'),
              platform: copyPlatform,
              digitalUrl: copyFormat === 'digital' && copyPlatform === 'Apple Books' ? 'ibooks://' : '',
              totalPages: Number(fd.get('copyTotalPages')) || 0
            });
            if (uploadedImageId) await linkImageToBook(uploadedImageId, created.id);
          }
          await evaluateAchievements();
          showToast(t('book.saved'), 'success');
          closeModal();
          renderCurrentRoute();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  );
}

const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_ICS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function formatReminderBadge(copy, lang = 'zh-HK') {
  const cfg = copy?.reminderConfig;
  if (cfg && cfg.time) {
    if (cfg.mode === 'daily') return ` ${lang === 'zh-HK' ? '每日' : 'Daily'} ${cfg.time}`;
    if (cfg.mode === 'weekly') {
      const wd = Number(cfg.weekday) || 0;
      return ` ${lang === 'zh-HK' ? `逢週${WEEKDAYS_ZH[wd]}` : WEEKDAYS_EN[wd]} ${cfg.time}`;
    }
    if (cfg.mode === 'once' && cfg.date) return ` ${cfg.date.slice(5)} ${cfg.time}`;
  }
  if (copy?.reminderTime) return ` ${copy.reminderTime}`;
  return '';
}

function downloadReadingReminderIcs(bookTitle, cfg) {
  const [hh, mm] = String(cfg?.time || '21:00').split(':').map((n) => Number(n) || 0);
  const now = new Date();
  let start;

  if (cfg?.mode === 'once' && cfg.date) {
    const [y, m, d] = cfg.date.split('-').map(Number);
    start = new Date(y, (m || 1) - 1, d || 1, hh, mm, 0);
  } else if (cfg?.mode === 'weekly') {
    const targetDay = Number(cfg.weekday) || 0;
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0);
    let diff = (targetDay - start.getDay() + 7) % 7;
    if (diff === 0 && start <= now) diff = 7;
    start.setDate(start.getDate() + diff);
  } else {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0);
    if (start <= now) start.setDate(start.getDate() + 1);
  }

  const pad = (n) => String(n).padStart(2, '0');
  const dtStart = `${start.getFullYear()}${pad(start.getMonth() + 1)}${pad(start.getDate())}T${pad(hh)}${pad(mm)}00`;
  const endDate = new Date(start.getTime() + 30 * 60000);
  const dtEnd = `${endDate.getFullYear()}${pad(endDate.getMonth() + 1)}${pad(endDate.getDate())}T${pad(endDate.getHours())}${pad(endDate.getMinutes())}00`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Pocket Library//Reading Reminder//EN',
    'BEGIN:VEVENT',
    `UID:pocket-lib-${Date.now()}@local`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`
  ];

  if (cfg?.mode === 'daily') {
    lines.push('RRULE:FREQ=DAILY');
  } else if (cfg?.mode === 'weekly') {
    const byday = WEEKDAYS_ICS[Number(cfg.weekday) || 0] || 'MO';
    lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${byday}`);
  }

  lines.push(
    `SUMMARY:📖 閱讀提醒：${bookTitle}`,
    'DESCRIPTION:Pocket Library 閱讀提醒',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:📖 係時候睇《${bookTitle}》啦！`,
    'TRIGGER:PT0M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  );

  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'reading-reminder.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function openReminderModal(book, copy) {
  const lang = getLang();
  const cfg = copy.reminderConfig || {
    mode: 'daily',
    date: todayDateStr(),
    weekday: new Date().getDay(),
    time: copy.reminderTime || '21:00'
  };

  openModal(
    lang === 'zh-HK' ? '🔔 設定閱讀提醒' : '🔔 Set Reading Reminder',
    `
      <form id="reminder-form" class="stack-md">
        <div style="font-size:0.88rem;color:var(--text-secondary);">📖 ${esc(book.title)}</div>

        <div class="field">
          <label>${lang === 'zh-HK' ? '提醒方式' : 'Reminder Type'}</label>
          <select class="select" name="mode" id="rem-mode">
            <option value="once" ${cfg.mode === 'once' ? 'selected' : ''}>${lang === 'zh-HK' ? '指定日期時間（單次）' : 'Specific Date & Time (Once)'}</option>
            <option value="daily" ${cfg.mode === 'daily' ? 'selected' : ''}>${lang === 'zh-HK' ? '每日循環提醒' : 'Repeat Daily'}</option>
            <option value="weekly" ${cfg.mode === 'weekly' ? 'selected' : ''}>${lang === 'zh-HK' ? '每週循環提醒（逢星期幾）' : 'Repeat Weekly (Day of Week)'}</option>
          </select>
        </div>

        <div class="field" id="rem-date-wrap" ${cfg.mode === 'once' ? '' : 'hidden'}>
          <label>${lang === 'zh-HK' ? '提醒日期' : 'Date'}</label>
          <input class="input" type="date" name="date" value="${esc(cfg.date || todayDateStr())}" />
        </div>

        <div class="field" id="rem-weekday-wrap" ${cfg.mode === 'weekly' ? '' : 'hidden'}>
          <label>${lang === 'zh-HK' ? '每逢星期幾' : 'Day of Week'}</label>
          <select class="select" name="weekday">
            ${WEEKDAYS_ZH.map((zh, i) => `<option value="${i}" ${Number(cfg.weekday) === i ? 'selected' : ''}>${lang === 'zh-HK' ? `每逢星期${zh}` : `Every ${WEEKDAYS_EN[i]}`}</option>`).join('')}
          </select>
        </div>

        <div class="field">
          <label>${lang === 'zh-HK' ? '提醒時間' : 'Time'}</label>
          <input class="input" type="time" name="time" value="${esc(cfg.time || '21:00')}" required />
        </div>

        <div class="row-between">
          <button type="button" class="btn btn-danger btn-sm" id="btn-rem-clear">🗑️ ${lang === 'zh-HK' ? '清除提醒' : 'Clear'}</button>
          <div class="row-wrap">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-rem-cancel">${esc(t('app.cancel'))}</button>
            <button type="submit" class="btn btn-brass btn-sm">📅 ${lang === 'zh-HK' ? '儲存並加入鬧鐘' : 'Save & Add Alarm'}</button>
          </div>
        </div>
      </form>
    `,
    (body) => {
      const modeSel = body.querySelector('#rem-mode');
      const dateWrap = body.querySelector('#rem-date-wrap');
      const weekdayWrap = body.querySelector('#rem-weekday-wrap');
      const syncMode = () => {
        const m = modeSel?.value || 'daily';
        if (dateWrap) dateWrap.hidden = m !== 'once';
        if (weekdayWrap) weekdayWrap.hidden = m !== 'weekly';
      };
      modeSel?.addEventListener('change', syncMode);
      syncMode();

      body.querySelector('#btn-rem-cancel')?.addEventListener('click', () => openBookDetailModal(book.id));

      body.querySelector('#btn-rem-clear')?.addEventListener('click', async () => {
        await updateCopy(copy.id, { reminderTime: '', reminderConfig: null });
        showToast(lang === 'zh-HK' ? '已清除閱讀提醒' : 'Reading reminder cleared', 'info');
        openBookDetailModal(book.id);
      });

      body.querySelector('#reminder-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const nextCfg = {
          mode: String(fd.get('mode') || 'daily'),
          date: String(fd.get('date') || todayDateStr()),
          weekday: Number(fd.get('weekday') || 0),
          time: String(fd.get('time') || '21:00')
        };
        await updateCopy(copy.id, { reminderTime: nextCfg.time, reminderConfig: nextCfg });
        downloadReadingReminderIcs(book.title, nextCfg);
        showToast(lang === 'zh-HK' ? '已儲存提醒並產生 iPhone 鬧鐘檔' : 'Reminder saved & alarm file generated', 'success');
        openBookDetailModal(book.id);
      });
    }
  );
}

async function openCopyFormModal(bookId, copy = null) {
  const [locations, platforms] = await Promise.all([
    getAvailableLocations(),
    getAvailablePlatforms()
  ]);
  const lang = getLang();
  const initialLoc = copy?.location || (copy?.isBorrowed ? 'Lent out' : 'Study');
  const isInitiallyLent = initialLoc === 'Lent out';

  openModal(
    copy ? t('app.edit') : t('library.addCopy'),
    `
      <form id="copy-form" class="stack-md">
        <div class="grid-2">
          <div class="field">
            <label>${esc(t('book.format'))}</label>
            <select class="select" name="format" id="copy-format-select">
              <option value="physical" ${copy?.format !== 'digital' ? 'selected' : ''}>${esc(t('book.physical'))}</option>
              <option value="digital" ${copy?.format === 'digital' ? 'selected' : ''}>${esc(t('book.digital'))}</option>
            </select>
          </div>
          <div class="field">
            <label>${esc(t('book.status'))}</label>
            <select class="select" name="status" id="copy-status-select">
              <option value="unread" ${copy?.status === 'unread' ? 'selected' : ''}>${esc(t('book.unread'))}</option>
              <option value="reading" ${copy?.status === 'reading' ? 'selected' : ''}>${esc(t('book.reading'))}</option>
              <option value="completed" ${copy?.status === 'completed' ? 'selected' : ''}>${esc(t('book.completed'))}</option>
            </select>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>${esc(t('book.currentPage'))}</label>
            <input class="input" id="copy-currentPage" type="number" inputmode="numeric" min="0" name="currentPage" value="${copy?.currentPage ?? 0}" />
          </div>
          <div class="field">
            <label>${esc(t('book.totalPages'))}</label>
            <input class="input" id="copy-totalPages" type="number" inputmode="numeric" min="0" name="totalPages" value="${copy?.totalPages ?? 0}" />
          </div>
        </div>
        <div class="field">
          <div class="row-between">
            <label for="copy-rating-slider">${esc(t('book.rating'))}</label>
            <div class="row-wrap">
              <span class="chip chip-amber" id="copy-rating-display">${copy?.rating ? `★ ${Number(copy.rating).toFixed(1)} / 5` : (lang === 'zh-HK' ? '未評分' : 'Unrated')}</span>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-clear-rating" style="min-height:30px;padding:2px 8px;">✕</button>
            </div>
          </div>
          <input class="brass-slider" id="copy-rating-slider" type="range" name="rating" min="0.9" max="5" step="0.1" value="${copy?.rating ?? 0.9}" />
          <div class="row-between" style="font-size:0.72rem;color:var(--text-muted);">
            <span>${lang === 'zh-HK' ? '未評分' : 'Unrated'}</span>
            <span>1.0</span>
            <span>2.0</span>
            <span>3.0</span>
            <span>4.0</span>
            <span>5.0</span>
          </div>
        </div>
        <div id="copy-physical-fields" class="stack-md" ${copy?.format === 'digital' ? 'hidden' : ''}>
          <div class="field">
            <label>${esc(t('book.location'))}</label>
            <select class="select" name="location" id="copy-location-select">
              ${locations.map((l) => `<option value="${esc(l)}" ${initialLoc === l ? 'selected' : ''}>${esc(getLocationLabel(l, lang))}</option>`).join('')}
            </select>
          </div>
          <div id="copy-lent-fields" class="grid-2" ${isInitiallyLent ? '' : 'hidden'}>
            <div class="field">
              <label>${esc(t('book.borrower'))}</label>
              <input class="input" name="borrower" value="${esc(copy?.borrower || '')}" />
            </div>
            <div class="field">
              <label>${esc(t('book.expectedReturn'))}</label>
              <input class="input" type="date" name="expectedReturnDate" value="${esc(copy?.expectedReturnDate || '')}" />
            </div>
          </div>
        </div>
        <div id="copy-digital-fields" class="stack-md" ${copy?.format !== 'digital' ? 'hidden' : ''}>
          <div class="field">
            <label>${esc(t('book.platform'))}</label>
            <select class="select" name="platform" id="copy-platform-select">
              ${platforms.map((p) => `<option value="${esc(p)}" ${copy?.platform === p ? 'selected' : ''}>${esc(getPlatformLabel(p, lang))}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>${esc(t('book.digitalUrl'))}</label>
            <input class="input" name="digitalUrl" id="copy-digital-url" placeholder="ibooks:// / https://..." value="${esc(copy?.digitalUrl || '')}" />
          </div>
        </div>
        <div class="row-between">
          <button type="button" class="btn btn-secondary" id="btn-cancel-copy">${esc(t('app.cancel'))}</button>
          <button type="submit" class="btn btn-brass">${esc(t('app.save'))}</button>
        </div>
      </form>
    `,
    (body) => {
      for (const sel of ['#copy-currentPage', '#copy-totalPages']) {
        const el = body.querySelector(sel);
        if (!el) continue;
        el.addEventListener('focus', () => {
          if (el.value.trim() === '0') el.value = '';
        });
        el.addEventListener('blur', () => {
          if (el.value.trim() === '') el.value = '0';
        });
      }

      const fmtSel = body.querySelector('#copy-format-select');
      const locSel = body.querySelector('#copy-location-select');
      const platSel = body.querySelector('#copy-platform-select');
      const digUrlInput = body.querySelector('#copy-digital-url');
      const physFields = body.querySelector('#copy-physical-fields');
      const digFields = body.querySelector('#copy-digital-fields');
      const lentFields = body.querySelector('#copy-lent-fields');
      const ratingSlider = body.querySelector('#copy-rating-slider');
      const ratingDisplay = body.querySelector('#copy-rating-display');

      const updateRatingLabel = () => {
        if (!ratingSlider || !ratingDisplay) return;
        const v = Number(ratingSlider.value);
        ratingDisplay.textContent = v >= 1 ? `★ ${v.toFixed(1)} / 5` : (lang === 'zh-HK' ? '未評分' : 'Unrated');
      };
      ratingSlider?.addEventListener('input', updateRatingLabel);
      body.querySelector('#btn-clear-rating')?.addEventListener('click', () => {
        if (ratingSlider) {
          ratingSlider.value = '0.9';
          updateRatingLabel();
        }
      });

      let autoFilledAppleBooks = false;
      digUrlInput?.addEventListener('input', () => {
        autoFilledAppleBooks = false;
      });

      const syncCopyFields = () => {
        const isDig = fmtSel?.value === 'digital';
        if (physFields) physFields.hidden = isDig;
        if (digFields) digFields.hidden = !isDig;
        if (lentFields) lentFields.hidden = isDig || locSel?.value !== 'Lent out';
        if (digUrlInput) {
          const curVal = digUrlInput.value.trim();
          const placeholderVal = (digUrlInput.getAttribute('placeholder') || '').trim();
          const isEmptyOrPlaceholder = !curVal || (placeholderVal && curVal === placeholderVal);
          if (isDig && platSel?.value === 'Apple Books') {
            if (isEmptyOrPlaceholder) {
              digUrlInput.value = 'ibooks://';
              autoFilledAppleBooks = true;
            }
          } else if (autoFilledAppleBooks && curVal === 'ibooks://') {
            digUrlInput.value = '';
            autoFilledAppleBooks = false;
          }
        }
      };

      fmtSel?.addEventListener('change', syncCopyFields);
      locSel?.addEventListener('change', syncCopyFields);
      platSel?.addEventListener('change', syncCopyFields);
      syncCopyFields();

      body.querySelector('#btn-cancel-copy')?.addEventListener('click', () => openBookDetailModal(bookId));
      body.querySelector('#copy-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const location = fd.get('location');
        const status = fd.get('status');
        const isBorrowed = fd.get('format') !== 'digital' && location === 'Lent out';
        const rawRating = Number(fd.get('rating'));
        const payload = {
          format: fd.get('format'),
          status,
          currentPage: Number(fd.get('currentPage')) || 0,
          totalPages: Number(fd.get('totalPages')) || 0,
          rating: rawRating >= 1 && rawRating <= 5 ? Math.round(rawRating * 10) / 10 : null,
          location,
          platform: fd.get('platform'),
          isBorrowed,
          borrower: isBorrowed ? fd.get('borrower') : '',
          expectedReturnDate: isBorrowed ? (fd.get('expectedReturnDate') || null) : null,
          digitalUrl: fd.get('digitalUrl')
        };
        try {
          if (copy) await updateCopy(copy.id, payload);
          else await addCopy(bookId, payload);
          await evaluateAchievements();
          showToast(t('book.copySaved'), 'success');
          openBookDetailModal(bookId);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  );
}

function openReadingLogModal(bookId, copy) {
  openModal(
    t('library.logReading'),
    `
      <form id="reading-log-form" class="stack-md">
        <div class="field">
          <label>${esc(t('journal.date'))}</label>
          <input class="input" type="date" name="date" value="${todayDateStr()}" required />
        </div>
        <div class="grid-2">
          <div class="field">
            <label>${esc(t('journal.startPage'))}</label>
            <input class="input" type="number" min="0" name="startPage" value="${copy?.currentPage ?? 0}" />
          </div>
          <div class="field">
            <label>${esc(t('journal.endPage'))}</label>
            <input class="input" type="number" min="0" name="endPage" value="${copy?.currentPage ?? 0}" />
          </div>
        </div>
        <div class="field">
          <label>${esc(t('journal.duration'))}</label>
          <input class="input" type="number" min="0" name="durationMinutes" placeholder="30" />
        </div>
        <div class="field">
          <label>${esc(t('journal.notes'))}</label>
          <textarea class="textarea" name="notes"></textarea>
        </div>
        <div class="row-between">
          <button type="button" class="btn btn-secondary" id="btn-cancel-log">${esc(t('app.cancel'))}</button>
          <button type="submit" class="btn btn-brass">${esc(t('app.save'))}</button>
        </div>
      </form>
    `,
    (body) => {
      body.querySelector('#btn-cancel-log')?.addEventListener('click', () => openBookDetailModal(bookId));
      body.querySelector('#reading-log-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await logReadingSession({
            bookId,
            copyId: copy?.id || null,
            date: fd.get('date'),
            startPage: fd.get('startPage'),
            endPage: fd.get('endPage'),
            durationMinutes: fd.get('durationMinutes'),
            notes: fd.get('notes')
          });
          await evaluateAchievements();
          showToast(t('journal.saved'), 'success');
          openBookDetailModal(bookId);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  );
}

/* =========================================================
   VIEW 3: WISHLIST
   ========================================================= */
async function renderWishlist(main) {
  const items = await getAllWishlistItems();

  main.innerHTML = `
    <section class="view-section">
      <div class="row-between">
        <h2>📜 ${esc(t('wishlist.title'))}</h2>
        <button type="button" class="btn btn-brass btn-sm" id="btn-add-wish">➕ ${esc(t('wishlist.add'))}</button>
      </div>

      ${
        items.length === 0
          ? `<div class="empty-state"><div class="empty-icon">📜</div><p>${esc(t('wishlist.empty'))}</p></div>`
          : `<div class="stack-md">
              ${items
                .map(
                  (w) => `
                <div class="parchment-card">
                  <div class="row-between">
                    <div style="font-family:var(--font-serif);font-weight:700;font-size:1.05rem;">${esc(w.title)}</div>
                    <span class="chip" style="color:var(--parchment-ink);border-color:var(--brass-dark);">${esc(t(`wishlist.status${w.status.charAt(0).toUpperCase() + w.status.slice(1)}`))}</span>
                  </div>
                  <div class="muted" style="font-size:0.85rem;margin-top:2px;">${esc(w.authors || '—')} ${w.isbn13 ? `· ISBN ${esc(w.isbn13)}` : ''}</div>
                  <div class="row-wrap" style="margin-top:8px;">
                    <span class="chip" style="color:var(--parchment-ink);">${esc(t('wishlist.priority'))}: ${esc(t(`wishlist.${w.priority}`))}</span>
                    ${w.source ? `<span class="chip" style="color:var(--parchment-ink);">🏪 ${esc(w.source)}</span>` : ''}
                    ${w.budget !== null ? `<span class="chip" style="color:var(--parchment-ink);">${esc(t('wishlist.budget'))}: ${esc(w.currency)} ${w.budget}</span>` : ''}
                    ${w.actualPrice !== null ? `<span class="chip" style="color:var(--parchment-ink);">${esc(t('wishlist.actualPrice'))}: ${esc(w.currency)} ${w.actualPrice}</span>` : ''}
                  </div>
                  ${w.reason ? `<p style="font-size:0.86rem;margin-top:8px;">${esc(w.reason)}</p>` : ''}
                  <div class="row-wrap" style="margin-top:10px;">
                    ${
                      w.status !== 'purchased'
                        ? `<button type="button" class="btn btn-wax btn-sm" data-buy-wish="${esc(w.id)}">🛍️ ${esc(t('wishlist.markPurchased'))}</button>`
                        : ''
                    }
                    <button type="button" class="btn btn-danger btn-sm" style="color:var(--crimson-wax);" data-del-wish="${esc(w.id)}">🗑️ ${esc(t('app.delete'))}</button>
                  </div>
                </div>`
                )
                .join('')}
            </div>`
      }
    </section>
  `;

  main.querySelector('#btn-add-wish')?.addEventListener('click', () => openWishlistFormModal());

  main.querySelectorAll('[data-del-wish]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await softDeleteWishlistItem(btn.dataset.delWish);
      renderWishlist(main);
    });
  });

  main.querySelectorAll('[data-buy-wish]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = items.find((x) => x.id === btn.dataset.buyWish);
      if (item) openPurchaseWishlistModal(item);
    });
  });
}

function openWishlistFormModal() {
  const lang = getLang();
  let pendingCompressedCover = null;

  openModal(
    t('wishlist.add'),
    `
      <form id="wish-form" class="stack-md">
        <div class="row-wrap" style="align-items:center;gap:12px;">
          <div id="wish-cover-preview" class="book-cover-box" style="width:52px;height:76px;border-radius:6px;flex-shrink:0;">
            <span style="font-size:1.3rem;">📖</span>
          </div>
          <div class="stack-sm" style="flex:1;min-width:0;">
            <input type="file" id="wish-cover-input" accept="image/*" hidden />
            <button type="button" class="btn btn-secondary btn-sm" id="btn-wish-upload-cover">
              📷 ${esc(lang === 'zh-HK' ? '上傳封面 / ISBN 識別' : 'Upload Cover / Scan ISBN')}
            </button>
            <div id="wish-ai-status" style="font-size:0.76rem;color:var(--text-muted);"></div>
          </div>
        </div>
        <div class="field"><label>${esc(t('book.title'))} *</label><input class="input" id="wish-title" name="title" required /></div>
        <div class="field"><label>${esc(t('book.authors'))}</label><input class="input" id="wish-authors" name="authors" /></div>
        <div class="grid-2">
          <div class="field">
            <label>${esc(t('book.isbn13'))}</label>
            <div style="display:flex;gap:4px;align-items:center;">
              <input class="input" id="wish-isbn13" name="isbn13" inputmode="numeric" style="flex:1;" />
              <button type="button" class="btn-icon" id="btn-wish-isbn-lookup" style="min-width:38px;width:38px;min-height:42px;" title="${esc(lang === 'zh-HK' ? '以 ISBN 查詢書目' : 'Lookup by ISBN')}">🔍</button>
            </div>
          </div>
          <div class="field">
            <label>${esc(t('wishlist.priority'))}</label>
            <select class="select" name="priority">
              <option value="high">${esc(t('wishlist.high'))}</option>
              <option value="medium" selected>${esc(t('wishlist.medium'))}</option>
              <option value="low">${esc(t('wishlist.low'))}</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label>${esc(t('wishlist.source'))}</label>
          <input class="input" name="source" placeholder="${esc(t('wishlist.sourcePlaceholder'))}" />
        </div>
        <div class="grid-2">
          <div class="field"><label>${esc(t('wishlist.budget'))}</label><input class="input" type="number" step="0.01" name="budget" /></div>
          <div class="field"><label>${esc(t('wishlist.currency'))}</label><input class="input" name="currency" value="HKD" /></div>
        </div>
        <div class="field"><label>${esc(t('wishlist.reason'))}</label><textarea class="textarea" name="reason"></textarea></div>
        <div class="row-between">
          <button type="button" class="btn btn-secondary" id="btn-cancel-wish">${esc(t('app.cancel'))}</button>
          <button type="submit" class="btn btn-brass">${esc(t('app.save'))}</button>
        </div>
      </form>
    `,
    (body) => {
      const titleInput = body.querySelector('#wish-title');
      const authorsInput = body.querySelector('#wish-authors');
      const isbnInput = body.querySelector('#wish-isbn13');
      const statusEl = body.querySelector('#wish-ai-status');
      const previewBox = body.querySelector('#wish-cover-preview');
      const coverInput = body.querySelector('#wish-cover-input');

      body.querySelector('#btn-wish-upload-cover')?.addEventListener('click', () => coverInput?.click());

      coverInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          pendingCompressedCover = await compressCoverImage(file);
          if (previewBox && pendingCompressedCover.dataUrl) {
            previewBox.innerHTML = `<img src="${pendingCompressedCover.dataUrl}" alt="Cover preview" style="width:100%;height:100%;object-fit:cover;" />`;
          }
          if (navigator.onLine === false) {
            if (statusEl) statusEl.textContent = lang === 'zh-HK' ? '已儲存封面（離線狀態，請手動輸入書名）' : 'Cover attached (offline — enter title manually)';
            return;
          }
          if (statusEl) statusEl.textContent = lang === 'zh-HK' ? '✨ 正在識別封面書名與 ISBN…' : '✨ Reading book details from cover…';
          const aiData = await recognizeBookCover(pendingCompressedCover.blob);
          if (aiData?.title && !titleInput.value.trim()) titleInput.value = aiData.title;
          if (Array.isArray(aiData?.authors) && aiData.authors.length && !authorsInput.value.trim()) {
            authorsInput.value = aiData.authors.join(', ');
          }
          const detectedIsbn = aiData?.isbn13 || aiData?.isbn10 || '';
          if (detectedIsbn && !isbnInput.value.trim()) isbnInput.value = detectedIsbn;
          if (statusEl) statusEl.textContent = lang === 'zh-HK' ? '✓ 已從封面自動填入資料' : '✓ Auto-filled from cover';
        } catch (err) {
          if (statusEl) statusEl.textContent = err?.message || (lang === 'zh-HK' ? '封面識別失敗，請手動輸入' : 'Cover recognition failed — enter manually');
        }
      });

      body.querySelector('#btn-wish-isbn-lookup')?.addEventListener('click', async () => {
        const isbn = (isbnInput?.value || '').trim();
        if (!isbn) {
          showToast(lang === 'zh-HK' ? '請先輸入 ISBN-13' : 'Enter an ISBN-13 first', 'info');
          return;
        }
        if (navigator.onLine === false) {
          showToast(lang === 'zh-HK' ? '離線狀態下無法查詢' : 'Offline — lookup unavailable', 'error');
          return;
        }
        if (statusEl) statusEl.textContent = lang === 'zh-HK' ? '🔍 正在查詢 ISBN…' : '🔍 Looking up ISBN…';
        try {
          const matches = await lookupPublicBookApis({ isbn });
          const found = matches[0];
          if (!found) {
            if (statusEl) statusEl.textContent = lang === 'zh-HK' ? '找不到此 ISBN 資料' : 'No book found for this ISBN';
            return;
          }
          if (found.title && !titleInput.value.trim()) titleInput.value = found.title;
          if (found.authors?.length && !authorsInput.value.trim()) authorsInput.value = found.authors.join(', ');
          if (found.coverUrl && !pendingCompressedCover) {
            try {
              const imgRes = await fetch(found.coverUrl);
              if (imgRes.ok) {
                pendingCompressedCover = await compressCoverImage(await imgRes.blob());
                if (previewBox && pendingCompressedCover.dataUrl) {
                  previewBox.innerHTML = `<img src="${pendingCompressedCover.dataUrl}" alt="Cover preview" style="width:100%;height:100%;object-fit:cover;" />`;
                }
              }
            } catch {
              // Non-fatal
            }
          }
          if (statusEl) statusEl.textContent = lang === 'zh-HK' ? '✓ 已從 ISBN 自動填入資料' : '✓ Auto-filled from ISBN';
        } catch (err) {
          if (statusEl) statusEl.textContent = err?.message || 'Lookup failed';
        }
      });

      body.querySelector('#btn-cancel-wish')?.addEventListener('click', closeModal);
      body.querySelector('#wish-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        let coverImageId = null;
        if (pendingCompressedCover) {
          const savedImg = await saveCompressedBookImage(pendingCompressedCover, null);
          coverImageId = savedImg.id;
        }
        await addWishlistItem({
          title: fd.get('title'),
          authors: fd.get('authors'),
          isbn13: fd.get('isbn13'),
          coverImageId,
          priority: fd.get('priority'),
          source: fd.get('source'),
          budget: fd.get('budget'),
          currency: fd.get('currency'),
          reason: fd.get('reason')
        });
        closeModal();
        renderCurrentRoute();
      });
    }
  );
}

async function openPurchaseWishlistModal(item) {
  const duplicates = await checkWishlistDuplicate(item);
  const dupBook = duplicates[0] || null;

  openModal(
    t('wishlist.markPurchased'),
    `
      <form id="purchase-wish-form" class="stack-md">
        <p>${esc(t('wishlist.chooseFormat'))}</p>
        ${
          dupBook
            ? `<div class="notice-box">${esc(t('wishlist.duplicateFound', { title: dupBook.title }))}</div>
               <div class="field">
                 <select class="select" name="dupAction">
                   <option value="copy">${esc(t('wishlist.addAsCopy'))}</option>
                   <option value="new">${esc(t('wishlist.createNewBook'))}</option>
                 </select>
               </div>`
            : ''
        }
        <div class="grid-2">
          <div class="field">
            <label>${esc(t('book.format'))}</label>
            <select class="select" name="format">
              <option value="physical">${esc(t('book.physical'))}</option>
              <option value="digital">${esc(t('book.digital'))}</option>
            </select>
          </div>
          <div class="field">
            <label>${esc(t('wishlist.actualPrice'))}</label>
            <input class="input" type="number" step="0.01" name="actualPrice" value="${item.budget ?? ''}" />
          </div>
        </div>
        <div class="row-between">
          <button type="button" class="btn btn-secondary" id="btn-cancel-buy">${esc(t('app.cancel'))}</button>
          <button type="submit" class="btn btn-brass">${esc(t('app.confirm'))}</button>
        </div>
      </form>
    `,
    (body) => {
      body.querySelector('#btn-cancel-buy')?.addEventListener('click', closeModal);
      body.querySelector('#purchase-wish-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const existingBookId = dupBook && fd.get('dupAction') === 'copy' ? dupBook.id : null;
        await purchaseWishlistItem(item.id, {
          format: fd.get('format'),
          actualPrice: fd.get('actualPrice'),
          existingBookId
        });
        await evaluateAchievements();
        showToast(t('wishlist.converted'), 'success');
        closeModal();
        renderCurrentRoute();
      });
    }
  );
}

/* =========================================================
   VIEW 4: WORKSHOP (SETTINGS, AI, BACKUP, PRIVACY)
   ========================================================= */
async function renderWorkshop(main) {
  const [settings, storage, categories] = await Promise.all([
    getAllSettings(),
    getStorageEstimate(),
    getAllCategories()
  ]);
  const hasKey = Boolean(getGeminiApiKey());
  const usageMb = (storage.usage / (1024 * 1024)).toFixed(2);
  const quotaMb = storage.quota ? (storage.quota / (1024 * 1024)).toFixed(0) : '—';
  const lastMeta = settings.lastBackupMeta;

  main.innerHTML = `
    <section class="view-section">
      <h2>⚙️ ${esc(t('workshop.title'))}</h2>

      <!-- Language -->
      <div class="wood-panel stack-sm">
        <h3>🌐 ${esc(t('workshop.language'))}</h3>
        <div class="segmented">
          <button type="button" class="${getLang() === 'zh-HK' ? 'active' : ''}" data-set-lang="zh-HK">繁體中文（香港）</button>
          <button type="button" class="${getLang() === 'en' ? 'active' : ''}" data-set-lang="en">English</button>
        </div>
      </div>

      <!-- Gemini AI Settings -->
      <div class="wood-panel stack-md">
        <h3>✨ ${esc(t('workshop.geminiSection'))}</h3>
        <div id="ws-key-status-badge">
          ${
            hasKey
              ? `<span class="chip chip-olive" style="font-size:0.82rem;padding:5px 12px;">✅ ${getLang() === 'zh-HK' ? '目前狀態：個人專屬 API Key（獨立穩定額度）' : 'Mode: Personal API Key (Dedicated Quota)'}</span>`
              : `<span class="chip chip-amber" style="font-size:0.82rem;padding:5px 12px;">✨ ${getLang() === 'zh-HK' ? `目前狀態：新手體驗模式（剩餘 ${getTrialRemainingCount()} / ${TRIAL_LIMIT} 次試用額度）` : `Mode: Free Trial (${getTrialRemainingCount()} / ${TRIAL_LIMIT} left)`}</span>`
          }
        </div>
        <div class="notice-box">${esc(t('workshop.keyWarning'))}</div>
        <div class="field">
          <label>${esc(t('workshop.apiKey'))} ${hasKey ? '<span class="chip chip-olive">Configured</span>' : ''}</label>
          <input class="input" type="password" id="ws-api-key" placeholder="${esc(t('workshop.apiKeyPlaceholder'))}" autocomplete="off" />
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-brass btn-sm" id="btn-save-key">${esc(t('workshop.saveKey'))}</button>
          <button type="button" class="btn btn-danger btn-sm" id="btn-remove-key">${esc(t('workshop.removeKey'))}</button>
        </div>
        <details class="parchment-card" style="padding:10px 12px;">
          <summary style="cursor:pointer;font-weight:700;font-size:0.88rem;color:var(--parchment-ink);">
            📖 ${getLang() === 'zh-HK' ? '如何 1 分鐘免費取得個人 Gemini API Key？' : 'How to get a free personal Gemini API Key in 1 minute?'}
          </summary>
          <ol style="margin:8px 0 0 18px;padding:0;font-size:0.84rem;display:flex;flex-direction:column;gap:6px;color:var(--parchment-ink);">
            <li>${getLang() === 'zh-HK' ? '前往並登入 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" style="color:#8B2626;text-decoration:underline;">Google AI Studio</a>（使用一般 Google 帳號免費登入）。' : 'Sign in to <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" style="color:#8B2626;text-decoration:underline;">Google AI Studio</a> with your Google account.'}</li>
            <li>${getLang() === 'zh-HK' ? '點擊 <strong>Create API key</strong> 免費建立一組個人專屬金鑰。' : 'Click <strong>Create API key</strong> to generate your free personal key.'}</li>
            <li>${getLang() === 'zh-HK' ? '複製金鑰並貼回上方「Gemini API 金鑰」輸入框，按「儲存金鑰」即可享有獨立穩定額度。' : 'Copy the key, paste it into the input above, and tap Save Key.'}</li>
          </ol>
        </details>
        <div class="stack-sm">
          <div class="field">
            <label>${esc(t('workshop.apiModel'))}</label>
            <select class="select" id="ws-model" style="width:100%;min-width:0;max-width:100%;">
              <option value="gemini-3.5-flash-lite" ${settings.geminiModel === 'gemini-3.5-flash-lite' ? 'selected' : ''}>gemini-3.5-flash-lite (${getLang() === 'zh-HK' ? '極速推薦' : 'Fastest'})</option>
              <option value="gemini-flash-latest" ${settings.geminiModel === 'gemini-flash-latest' ? 'selected' : ''}>gemini-flash-latest</option>
              ${
                !['gemini-3.5-flash-lite', 'gemini-flash-latest'].includes(settings.geminiModel)
                  ? `<option value="${esc(settings.geminiModel)}" selected>${esc(settings.geminiModel)}</option>`
                  : ''
              }
            </select>
          </div>
          <div class="field">
            <label>${esc(t('workshop.apiEndpoint'))}</label>
            <input class="input" id="ws-endpoint" value="${esc(settings.geminiEndpoint)}" style="width:100%;min-width:0;max-width:100%;" />
          </div>
        </div>
        <div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-save-ai-cfg">${esc(t('app.save'))}</button>
        </div>
      </div>

      <!-- Backup & Restore -->
      <div class="wood-panel stack-md">
        <h3>🔐 ${esc(t('workshop.backupSection'))}</h3>
        <div style="font-size:0.84rem;color:var(--text-secondary);">
          ${
            lastMeta
              ? `${esc(t('workshop.lastBackup'))}: <strong>${esc(lastMeta.date.slice(0, 19).replace('T', ' '))}</strong> (${lastMeta.books} books, ${lastMeta.copies} copies, ${lastMeta.images} images, v${lastMeta.version})`
              : esc(t('workshop.noBackupYet'))
          }
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-export-json">📄 ${esc(t('workshop.exportJson'))}</button>
          <button type="button" class="btn btn-brass btn-sm" id="btn-export-plib">🔐 ${esc(t('workshop.exportEncrypted'))}</button>
        </div>
        <div class="field">
          <label>${esc(t('workshop.importBackup'))}</label>
          <input class="input" type="file" id="ws-import-file" accept=".json,.plib,.elib,application/json" />
        </div>
      </div>

      <!-- Local Storage Usage -->
      <div class="wood-panel stack-sm">
        <h3>💾 ${esc(t('workshop.storageSection'))}</h3>
        <div style="font-size:0.9rem;">${usageMb} MB / ${quotaMb} MB ${storage.persisted ? '· <span class="chip chip-olive">Persistent</span>' : ''}</div>
        <div style="font-size:0.75rem;color:var(--text-muted);">
          ${esc(getLang() === 'zh-HK' ? '僅計算藏書文字與封面圖片實際佔用空間（不含離線網頁快取）' : 'Measures actual book records & cover images only (excludes offline app cache).')}
        </div>
        <div class="notice-box">${esc(t('workshop.storageWarning'))}</div>
        <div class="row-wrap">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-req-persist">${esc(t('workshop.requestPersist'))}</button>
          <button type="button" class="btn btn-brass btn-sm" id="btn-clean-orphans">🧹 ${getLang() === 'zh-HK' ? '清理孤兒圖片與快取' : 'Clean Orphan Images & Cache'}</button>
          <button type="button" class="btn btn-danger btn-sm" id="btn-wipe-library">🗑️ ${getLang() === 'zh-HK' ? '清空所有藏書資料' : 'Clear All Library Data'}</button>
        </div>
      </div>

      <!-- Display & Motion Preferences -->
      <div class="wood-panel stack-sm">
        <h3>🕯️ ${esc(t('workshop.prefsSection'))}</h3>
        <label class="row-between" style="min-height:44px;">
          <span>${esc(t('workshop.enableAnimations'))}</span>
          <input type="checkbox" id="pref-anim" ${settings.animationsEnabled ? 'checked' : ''} />
        </label>
        <label class="row-between" style="min-height:44px;">
          <span>${esc(t('workshop.reducedMotion'))}</span>
          <input type="checkbox" id="pref-reduced" ${settings.reducedMotion ? 'checked' : ''} />
        </label>
      </div>

      <!-- Privacy & Version -->
      <div class="wood-panel stack-sm">
        <h3>🛡️ ${esc(t('workshop.privacySection'))}</h3>
        <p style="font-size:0.86rem;color:var(--text-secondary);">${esc(t('workshop.privacyText'))}</p>
        <div style="font-size:0.8rem;color:var(--text-muted);margin-top:6px;">
          POCKET LIBRARY · v${APP_VERSION} · ${getLang() === 'zh-HK' ? `最後更新：${APP_UPDATED_AT}` : `Updated: ${APP_UPDATED_AT}`} · ${categories.length} categories
        </div>
      </div>
    </section>
  `;

  main.querySelectorAll('[data-set-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setLang(btn.dataset.setLang);
      updateChromeText();
      renderWorkshop(main);
    });
  });

  main.querySelector('#btn-save-key')?.addEventListener('click', () => {
    const val = main.querySelector('#ws-api-key').value.trim();
    if (!val) return;
    setGeminiApiKey(val);
    main.querySelector('#ws-api-key').value = '';
    showToast(t('workshop.keySaved'), 'success');
    const keyLabel = main.querySelector('#ws-api-key')?.closest('.field')?.querySelector('label');
    if (keyLabel && !keyLabel.querySelector('.chip-olive')) {
      keyLabel.insertAdjacentHTML('beforeend', ' <span class="chip chip-olive">Configured</span>');
    }
    const badgeBox = main.querySelector('#ws-key-status-badge');
    if (badgeBox) {
      badgeBox.innerHTML = `<span class="chip chip-olive" style="font-size:0.82rem;padding:5px 12px;">✅ ${getLang() === 'zh-HK' ? '目前狀態：個人專屬 API Key（獨立穩定額度）' : 'Mode: Personal API Key (Dedicated Quota)'}</span>`;
    }
  });

  main.querySelector('#btn-remove-key')?.addEventListener('click', () => {
    removeGeminiApiKey();
    showToast(t('workshop.keyRemoved'), 'info');
    main.querySelector('#ws-api-key')?.closest('.field')?.querySelector('.chip-olive')?.remove();
    const badgeBox = main.querySelector('#ws-key-status-badge');
    if (badgeBox) {
      badgeBox.innerHTML = `<span class="chip chip-amber" style="font-size:0.82rem;padding:5px 12px;">✨ ${getLang() === 'zh-HK' ? `目前狀態：新手體驗模式（剩餘 ${getTrialRemainingCount()} / ${TRIAL_LIMIT} 次試用額度）` : `Mode: Free Trial (${getTrialRemainingCount()} / ${TRIAL_LIMIT} left)`}</span>`;
    }
  });

  main.querySelector('#btn-save-ai-cfg')?.addEventListener('click', async () => {
    const model = main.querySelector('#ws-model').value.trim() || 'gemini-3.5-flash-lite';
    const endpoint =
      main.querySelector('#ws-endpoint').value.trim() || 'https://generativelanguage.googleapis.com/v1beta/models';
    await setSetting('geminiModel', model);
    await setSetting('geminiEndpoint', endpoint);
    main.querySelector('#ws-model').value = model;
    main.querySelector('#ws-endpoint').value = endpoint;
    showToast(t('app.save'), 'success');
  });

  main.querySelector('#btn-export-json')?.addEventListener('click', async () => {
    try {
      await triggerBackupDownload({ encrypted: false });
      showToast(t('workshop.backupSuccess'), 'success');
      renderWorkshop(main);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  main.querySelector('#btn-export-plib')?.addEventListener('click', () => {
    openModal(
      t('workshop.exportEncrypted'),
      `
        <form id="plib-pass-form" class="stack-md">
          <div class="field">
            <label>${esc(t('workshop.encryptPassword'))} (min 4 chars)</label>
            <input class="input" type="password" name="password" minlength="4" required />
          </div>
          <button type="submit" class="btn btn-brass">${esc(t('workshop.exportEncrypted'))}</button>
        </form>
      `,
      (body) => {
        body.querySelector('#plib-pass-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const pass = new FormData(e.target).get('password');
          try {
            await triggerBackupDownload({ encrypted: true, password: String(pass) });
            showToast(t('workshop.backupSuccess'), 'success');
            closeModal();
            renderWorkshop(main);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }
    );
  });

  main.querySelector('#ws-import-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const info = inspectBackupText(text);
      if (info.encrypted) {
        openModal(
          t('workshop.decryptPassword'),
          `
            <form id="decrypt-form" class="stack-md">
              <div class="field">
                <label>${esc(t('workshop.decryptPassword'))}</label>
                <input class="input" type="password" name="password" required />
              </div>
              <button type="submit" class="btn btn-brass">${esc(t('app.confirm'))}</button>
            </form>
          `,
          (body) => {
            body.querySelector('#decrypt-form')?.addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const pass = String(new FormData(ev.target).get('password'));
              try {
                const payload = await decryptBackupEnvelope(info.envelope, pass);
                openRestorePreviewModal(payload);
              } catch {
                showToast(t('workshop.wrongPassword'), 'error');
              }
            });
          }
        );
      } else {
        openRestorePreviewModal(info.payload);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  main.querySelector('#btn-req-persist')?.addEventListener('click', async () => {
    const ok = await requestPersistentStorage();
    showToast(ok ? 'Persistent storage granted' : 'Browser declined persistent storage', ok ? 'success' : 'info');
    renderWorkshop(main);
  });

  main.querySelector('#btn-clean-orphans')?.addEventListener('click', async () => {
    const { removedImages, removedCaches } = await cleanupOrphanImagesAndCaches();
    await getStorageEstimate();
    const msg =
      getLang() === 'zh-HK'
        ? `已清理 ${removedImages} 張孤兒圖片及 ${removedCaches} 個舊快取`
        : `Cleaned ${removedImages} orphan image(s) and ${removedCaches} stale cache(s)`;
    showToast(msg, 'success');
    renderWorkshop(main);
  });

  main.querySelector('#btn-wipe-library')?.addEventListener('click', async () => {
    const lang = getLang();
    const ok = window.confirm(
      lang === 'zh-HK'
        ? '確定要清空所有藏書、副本、封面圖片、閱讀日誌、筆記與心願單並重新開始嗎？（會保留你的 Gemini API 金鑰與介面設定）'
        : 'Permanently clear all books, copies, cover images, reading logs, notes, and wishlist to start fresh? (Your Gemini API key and settings will be preserved.)'
    );
    if (!ok) return;
    await clearAllLibraryData();
    clearThumbnailCache();
    state.dailyRec = null;
    await getStorageEstimate();
    showToast(lang === 'zh-HK' ? '已清空所有藏書資料，可以重新開始！' : 'All library records cleared!', 'success');
    renderWorkshop(main);
  });

  const savePrefs = async () => {
    const animationsEnabled = main.querySelector('#pref-anim').checked;
    const reducedMotion = main.querySelector('#pref-reduced').checked;
    await setSetting('animationsEnabled', animationsEnabled);
    await setSetting('reducedMotion', reducedMotion);
    applyMotionPreferences({ animationsEnabled, reducedMotion });
  };

  main.querySelector('#pref-anim')?.addEventListener('change', savePrefs);
  main.querySelector('#pref-reduced')?.addEventListener('change', savePrefs);
}

function openRestorePreviewModal(payload) {
  const summary = summarizeBackupPayload(payload);
  openModal(
    t('workshop.importBackup'),
    `
      <div class="stack-md">
        <div class="parchment-card">
          <div><strong>Schema v${summary.schemaVersion}</strong> · ${esc(summary.exportedAt.slice(0, 19).replace('T', ' '))}</div>
          <div style="margin-top:6px;font-size:0.9rem;">
            Books: ${summary.books} · Copies: ${summary.copies} · Images: ${summary.images} · Logs: ${summary.readingLogs} · Notes: ${summary.notes} · Wishlist: ${summary.wishlists}
          </div>
        </div>
        <button type="button" class="btn btn-brass" id="btn-restore-merge">${esc(t('workshop.mergeMode'))}</button>
        <button type="button" class="btn btn-danger" id="btn-restore-full">${esc(t('workshop.fullRestoreMode'))}</button>
      </div>
    `,
    (body) => {
      const run = async (mode) => {
        try {
          await restoreBackupPayload(payload, { mode });
          state.dailyRec = null;
          showToast(t('workshop.restoreSuccess'), 'success');
          closeModal();
          renderCurrentRoute();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
      body.querySelector('#btn-restore-merge')?.addEventListener('click', () => run('merge'));
      body.querySelector('#btn-restore-full')?.addEventListener('click', () => run('full'));
    }
  );
}

/* =========================================================
   WAX SEAL ADD BOOK MENU (AI PHOTO, UPLOAD, ISBN, MANUAL)
   ========================================================= */
function openWaxSealMenu() {
  openModal(
    t('addMenu.title'),
    `
      <div class="stack-md">
        <button type="button" class="btn btn-wax" id="add-take-photo">${esc(t('addMenu.takePhoto'))}</button>
        <button type="button" class="btn btn-secondary" id="add-scan-isbn">${esc(t('addMenu.scanIsbn'))}</button>
        <button type="button" class="btn btn-secondary" id="add-manual">${esc(t('addMenu.manualEntry'))}</button>
      </div>
    `,
    (body) => {
      body.querySelector('#add-take-photo')?.addEventListener('click', () => openAiCaptureModal(false));
      body.querySelector('#add-scan-isbn')?.addEventListener('click', () => openBarcodeModal());
      body.querySelector('#add-manual')?.addEventListener('click', () => openBookFormModal());
    }
  );
}

function openAiCaptureModal(useCamera = false) {
  let stagedImage = null;
  const lang = getLang();
  const isPersonal = hasPersonalGeminiApiKey();
  const trialRemaining = getTrialRemainingCount();

  openModal(
    t('ai.title'),
    `
      <div class="stack-md">
        ${navigator.onLine === false ? `<div class="notice-box danger">${esc(t('ai.offlineMsg'))}</div>` : ''}
        <input class="input" type="file" id="ai-file-input" accept="image/*" ${useCamera ? 'capture="environment"' : ''} />
        <div id="ai-preview-box" style="text-align:center;"></div>
        <div id="ai-status-box"></div>
        ${
          !isPersonal
            ? `<button type="button" id="btn-ai-goto-workshop" style="font-size:0.8rem;color:var(--brass-bright);text-align:left;padding:6px 10px;border-radius:8px;background:rgba(197,155,39,0.12);border:1px solid var(--border-brass);">
                ✨ ${esc(
                  lang === 'zh-HK'
                    ? `新手免費體驗中（剩餘 ${trialRemaining} / ${TRIAL_LIMIT} 次辨識）｜點此綁定個人免費 Key 解除限制`
                    : `Free Trial Mode (${trialRemaining} / ${TRIAL_LIMIT} left) | Tap here to bind your free personal Key`
                )}
              </button>`
            : ''
        }
        <div class="row-wrap">
          <button type="button" class="btn btn-brass" id="btn-run-ai" disabled>${esc(t('ai.recognizeBtn'))}</button>
          <button type="button" class="btn btn-secondary" id="btn-ai-isbn">🔍 ${lang === 'zh-HK' ? '改用免費掃描 ISBN' : 'Scan ISBN (Free)'}</button>
          <button type="button" class="btn btn-secondary" id="btn-ai-manual">${esc(t('ai.manualFallback'))}</button>
        </div>
      </div>
    `,
    (body) => {
      const fileInput = body.querySelector('#ai-file-input');
      const previewBox = body.querySelector('#ai-preview-box');
      const statusBox = body.querySelector('#ai-status-box');
      const runBtn = body.querySelector('#btn-run-ai');

      body.querySelector('#btn-ai-goto-workshop')?.addEventListener('click', () => {
        closeModal();
        navigate('workshop');
      });

      body.querySelector('#btn-ai-isbn')?.addEventListener('click', () => {
        openBarcodeModal();
      });

      body.querySelector('#btn-ai-manual')?.addEventListener('click', () => {
        openBookFormModal({ prefill: stagedImage ? { pendingCompressedCover: stagedImage } : {} });
      });

      const renderAiPreview = () => {
        if (!stagedImage) return;
        const curLang = getLang();
        previewBox.innerHTML = `
          <img src="${stagedImage.dataUrl}" alt="Cover preview" style="max-height:220px;border-radius:10px;border:1px solid var(--border-brass);" />
          <div style="margin-top:8px;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-ai-rotate">🔄 ${curLang === 'zh-HK' ? '旋轉 90°' : 'Rotate 90°'}</button>
          </div>
          <p style="font-size:0.78rem;color:var(--text-muted);margin-top:6px;">${esc(t('ai.previewHint'))}</p>
        `;
        previewBox.querySelector('#btn-ai-rotate')?.addEventListener('click', async () => {
          try {
            stagedImage = await rotateCompressedImage90(stagedImage);
            renderAiPreview();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      };

      fileInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          stagedImage = await compressCoverImage(file);
          renderAiPreview();
          runBtn.disabled = false;
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      runBtn?.addEventListener('click', async () => {
        if (!stagedImage) return;
        runBtn.disabled = true;
        statusBox.innerHTML = `<div class="notice-box">🦉 ${esc(t('ai.recognizing'))}</div>`;
        try {
          const result = await recognizeBookCover(stagedImage.aiBlob || stagedImage.blob, {
            onRetry: ({ attempt, maxRetries }) => {
              statusBox.innerHTML = `<div class="notice-box">⏳ ${esc(t('ai.retrying', { attempt, max: maxRetries }))}</div>`;
            }
          });
          openBookFormModal({
            prefill: {
              ...result,
              pendingCompressedCover: stagedImage
            }
          });
        } catch (err) {
          let msg = err.message;
          const isTrialKeyHttpErr =
            !hasPersonalGeminiApiKey() &&
            (err.code === 'RATE_LIMIT' ||
              err.code === 'INVALID_KEY' ||
              (err.code === 'API_ERROR' && /HTTP\s*400\b/.test(err.detail || err.message || '')));
          const isTrialBlocked =
            err.code === 'TRIAL_EXHAUSTED' ||
            err.code === 'NO_API_KEY' ||
            isTrialKeyHttpErr;

          if (err.code === 'OFFLINE') msg = t('ai.offlineMsg');
          else if (isTrialBlocked) {
            msg =
              lang === 'zh-HK'
                ? '🎉 免費試用次數已達上限或目前共用額度繁忙，請前往『齒輪工坊』綁定你的免費個人 Google AI Studio API Key（以 AIzaSy 開頭）以繼續無限次使用。綁定個人 API Key 後，您先前已儲存的 5 本藏書將會完整保留，無需重新輸入（切勿刪除主畫面捷徑或清除瀏覽器資料）。'
                : '🎉 Free trial limit reached or shared quota is busy. Please go to Workshop to bind your free personal Google AI Studio API Key (starting with AIzaSy) for unlimited use. After binding your personal API Key, your previously saved 5 books will be completely preserved with no need to re-enter them (do not delete the Home Screen shortcut or clear browser data).';
          } else if (err.code === 'INVALID_KEY') msg = t('ai.errInvalidKey');
          else if (err.code === 'RATE_LIMIT') msg = t('ai.errRateLimit');
          else if (err.code === 'SERVER_OVERLOADED') msg = t('ai.errOverloaded');
          else if (err.code === 'NETWORK_ERROR') msg = t('ai.errNetwork');
          else if (err.code === 'INVALID_JSON') msg = t('ai.errJson');

          const detail = !isTrialBlocked && (err.detail || (err.message && err.message !== msg ? err.message : ''));
          statusBox.innerHTML = `<div class="notice-box ${isTrialBlocked ? '' : 'danger'}">
            <div>${esc(msg)}</div>
            ${detail ? `<div style="margin-top:6px;font-size:0.76rem;opacity:0.85;font-family:var(--font-mono);word-break:break-word;">${esc(detail)}</div>` : ''}
            ${
              isTrialBlocked
                ? `<div style="margin-top:8px;"><button type="button" class="btn btn-brass btn-sm" id="btn-err-goto-workshop">⚙️ ${lang === 'zh-HK' ? '前往齒輪工坊設定個人 Key' : 'Open Workshop Settings'}</button></div>`
                : ''
            }
          </div>`;
          statusBox.querySelector('#btn-err-goto-workshop')?.addEventListener('click', () => {
            closeModal();
            navigate('workshop');
          });
          runBtn.disabled = false;
        }
      });
    }
  );
}

function openBarcodeModal() {
  const lang = getLang();
  openModal(
    t('barcode.title'),
    `
      <div class="stack-md">
        <div id="isbn-video-wrap" style="position:relative;border-radius:10px;overflow:hidden;background:#000;" hidden>
          <video id="isbn-video" playsinline muted style="width:100%;max-height:240px;display:block;object-fit:cover;"></video>
          <div aria-hidden="true" style="position:absolute;left:12%;top:32%;width:76%;height:36%;border:2px solid var(--brass-bright);border-radius:8px;box-shadow:0 0 0 9999px rgba(0,0,0,0.42);pointer-events:none;"></div>
        </div>
        <div id="isbn-status-box"></div>
        <div class="row-wrap">
          <button type="button" class="btn btn-brass" id="btn-start-scan" style="flex:1;">📷 ${esc(t('barcode.startCamera'))}</button>
          <label class="btn btn-secondary" for="isbn-photo-input" style="flex:1;cursor:pointer;">
            🖼️ ${lang === 'zh-HK' ? '從相片辨識 / 影相掃描條碼' : 'Scan Barcode from Photo'}
          </label>
          <input class="sr-only" type="file" id="isbn-photo-input" accept="image/*" />
        </div>
        <form id="manual-isbn-form" class="stack-sm">
          <input class="input" name="isbn" placeholder="${esc(t('barcode.manualPlaceholder'))}" />
          <button type="submit" class="btn btn-secondary">${esc(t('barcode.useIsbn'))}</button>
        </form>
      </div>
    `,
    (body) => {
      const statusBox = body.querySelector('#isbn-status-box');
      const videoWrap = body.querySelector('#isbn-video-wrap');
      const video = body.querySelector('#isbn-video');

      const proceedWithIsbn = async (isbn) => {
        const clean = String(isbn || '').replace(/[^0-9Xx]/g, '').toUpperCase();
        if (!isValidIsbn(clean)) {
          showToast(lang === 'zh-HK' ? 'ISBN 格式不正確（需為 10 或 13 位數字）' : 'Invalid ISBN (must be 10 or 13 digits)', 'error');
          return;
        }
        const existing = await findBooksByIsbn(clean);
        if (existing.length) {
          showToast(`Existing book found: ${existing[0].title}`, 'info');
          openBookDetailModal(existing[0].id);
          return;
        }

        // Fast parallel public API lookup (Google Books + Open Library, 3s timeout, zero AI hallucination)
        let prefill = clean.length === 13 ? { isbn13: clean } : { isbn10: clean };
        let foundAny = false;

        if (navigator.onLine !== false) {
          statusBox.innerHTML = `<div class="notice-box">⚡ ${esc(lang === 'zh-HK' ? '正在並行查詢公開書庫...' : 'Searching public book databases...')}</div>`;
          const matches = await lookupPublicBookApis({ isbn: clean });
          const found = matches[0] || null;
          if (found) {
            foundAny = true;
            let pendingCompressedCover = null;
            if (found.coverUrl) {
              try {
                const imgRes = await fetch(found.coverUrl);
                if (imgRes.ok) {
                  const blob = await imgRes.blob();
                  pendingCompressedCover = await compressCoverImage(blob);
                }
              } catch {
                // Smooth fallback: keep blank cover if CORS blocks download
              }
            }
            const categoryId = found.categoryHint ? await findCategoryByCodeOrName(found.categoryHint) : 'cat-unclassified';
            prefill = {
              ...prefill,
              ...found,
              categoryId,
              pendingCompressedCover
            };
          }
        }

        if (!foundAny) {
          prefill.isbnNotFoundNotice = true;
        }
        openBookFormModal({ prefill });
      };

      body.querySelector('#manual-isbn-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        proceedWithIsbn(new FormData(e.target).get('isbn'));
      });

      body.querySelector('#btn-start-scan')?.addEventListener('click', async () => {
        videoWrap.hidden = false;
        statusBox.innerHTML = `<div class="notice-box">📷 ${esc(t('barcode.scanning'))}</div>`;
        activeBarcodeStop = await startIsbnScanner(
          video,
          (isbn) => {
            videoWrap.hidden = true;
            showToast(t('barcode.detected', { isbn }), 'success');
            proceedWithIsbn(isbn);
          },
          (err) => {
            videoWrap.hidden = true;
            statusBox.innerHTML = `<div class="notice-box danger">${esc(lang === 'zh-HK' ? '無法啟動即時相機掃描，請使用「從相片辨識 / 影相掃描條碼」或手動輸入。' : 'Could not start live camera scan. Use Photo Scan or manual entry.')} (${esc(err?.message || 'Camera error')})</div>`;
          }
        );
      });

      body.querySelector('#isbn-photo-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        statusBox.innerHTML = `<div class="notice-box">⚡ ${esc(lang === 'zh-HK' ? '正在本機極速掃描 ISBN 條碼…' : 'Decoding ISBN barcode locally…')}</div>`;
        const isbn = await decodeIsbnFromImageFile(file, 3000);
        e.target.value = '';
        if (isbn) {
          showToast(t('barcode.detected', { isbn }), 'success');
          proceedWithIsbn(isbn);
        } else {
          statusBox.innerHTML = `<div class="notice-box danger">${esc(lang === 'zh-HK' ? '無法清晰讀取條碼，請對準條碼重試或直接輸入 ISBN' : 'Could not clearly read barcode. Align barcode and retry or enter ISBN directly.')}</div>`;
        }
      });
    }
  );
}

/* =========================================================
   BOOTSTRAP & ROUTER
   ========================================================= */
async function renderCurrentRoute() {
  const { route } = getRoute();
  const main = document.getElementById('app-main');

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === route);
  });

  if (route === 'lobby') await renderLobby(main);
  else if (route === 'library') await renderLibrary(main);
  else if (route === 'wishlist') await renderWishlist(main);
  else if (route === 'workshop') await renderWorkshop(main);
}

async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        reloading = true;
        window.location.reload();
      });

      const reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
      const checkUpdate = () => reg.update().catch(() => {});
      checkUpdate();

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkUpdate();
        }
      });

      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            worker.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });
    } catch {
      // Non-fatal in non-HTTPS local preview contexts
    }
  }
}

async function boot() {
  await initDatabase();

  // One-time clean slate reset requested by user (runs once per browser/PWA container)
  const ONE_TIME_RESET_KEY = 'pocket_library_clean_slate_v1_0_31';
  if (typeof localStorage !== 'undefined' && localStorage.getItem(ONE_TIME_RESET_KEY) !== '1') {
    await clearAllLibraryData();
    clearThumbnailCache();
    localStorage.setItem(ONE_TIME_RESET_KEY, '1');
  } else {
    const recoveredCount = await migrateLegacyDataIfEmpty();
    if (recoveredCount > 0) {
      showToast(
        getLang() === 'zh-HK'
          ? `已成功恢復 ${recoveredCount} 本舊藏書`
          : `Successfully recovered ${recoveredCount} book(s) from legacy storage`,
        'success'
      );
    }
  }

  const settings = await getAllSettings();
  applyMotionPreferences(settings);
  document.documentElement.lang = getLang();
  updateChromeText();
  updateOfflineBanner();

  window.addEventListener('online', updateOfflineBanner);
  window.addEventListener('offline', updateOfflineBanner);

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  document.getElementById('wax-seal-btn')?.addEventListener('click', openWaxSealMenu);
  document.getElementById('modal-close')?.addEventListener('click', closeModal);
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  document.getElementById('quick-lang-toggle')?.addEventListener('click', () => {
    toggleLang();
    updateChromeText();
    renderCurrentRoute();
  });

  initRouter();
  onRouteChange(() => renderCurrentRoute());
  await renderCurrentRoute();
  registerServiceWorker();
}

boot();
