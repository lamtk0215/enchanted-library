const VALID_ROUTES = ['lobby', 'library', 'wishlist', 'workshop'];
let currentRoute = 'lobby';
let routeParams = {};
const listeners = new Set();

export function getRoute() {
  return { route: currentRoute, params: routeParams };
}

export function navigate(route, params = {}) {
  if (!VALID_ROUTES.includes(route)) route = 'lobby';
  currentRoute = route;
  routeParams = params;
  if (window.location.hash !== `#${route}`) {
    history.replaceState(null, '', `#${route}`);
  }
  notify();
}

export function onRouteChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  for (const fn of listeners) {
    fn(currentRoute, routeParams);
  }
}

export function initRouter() {
  const hash = (window.location.hash || '#lobby').replace('#', '');
  currentRoute = VALID_ROUTES.includes(hash) ? hash : 'lobby';
  window.addEventListener('hashchange', () => {
    const next = (window.location.hash || '#lobby').replace('#', '');
    if (VALID_ROUTES.includes(next) && next !== currentRoute) {
      currentRoute = next;
      routeParams = {};
      notify();
    }
  });
}
