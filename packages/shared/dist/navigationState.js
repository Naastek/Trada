export function readAllowedSearchParam(key, allowed, search) {
    const value = new URLSearchParams(search ?? window.location.search).get(key);
    return value !== null && allowed.includes(value) ? value : null;
}
function browserNavigationEnvironment() {
    return {
        hash: window.location.hash,
        pathname: window.location.pathname,
        search: window.location.search,
        replaceState: (path) => window.history.replaceState(null, '', path),
    };
}
export function replaceSearchParams(updates, environment = browserNavigationEnvironment()) {
    const { hash, pathname, search } = environment;
    const params = new URLSearchParams(search);
    for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === undefined) {
            params.delete(key);
        }
        else {
            params.set(key, value);
        }
    }
    const nextSearch = params.toString();
    environment.replaceState(`${pathname}${nextSearch ? `?${nextSearch}` : ''}${hash}`);
}
