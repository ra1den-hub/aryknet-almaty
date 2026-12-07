/** Two routes do not justify a router dependency: a tiny History API wrapper. */
import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

const NAV_EVENT = 'aryknet:navigate';

export interface RouteLocation {
  pathname: string;
  /** `?area=almaly` or '' */
  search: string;
}

const current = (): RouteLocation => ({ pathname: window.location.pathname, search: window.location.search });

/** Pushes `path` (with an optional query). `scroll: false` keeps the scroll position (same page, other area). */
export function navigate(path: string, { scroll = true }: { scroll?: boolean } = {}): void {
  if (path === window.location.pathname + window.location.search) return;
  window.history.pushState(null, '', path);
  window.dispatchEvent(new Event(NAV_EVENT));
  if (scroll) window.scrollTo(0, 0);
}

export function useLocation(): RouteLocation {
  const [location, setLocation] = useState(current);
  useEffect(() => {
    const update = () =>
      setLocation((prev) => {
        const next = current();
        return prev.pathname === next.pathname && prev.search === next.search ? prev : next;
      });
    window.addEventListener('popstate', update);
    window.addEventListener(NAV_EVENT, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(NAV_EVENT, update);
    };
  }, []);
  return location;
}

export function usePathname(): string {
  return useLocation().pathname;
}

/** A plain-click on the link: navigate in place. Ctrl/⌘/Shift/middle click keep the browser's behaviour. */
export function isPlainClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !(e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string };

export function Link({ to, onClick, ...rest }: LinkProps) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (!isPlainClick(e)) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={handle} {...rest} />;
}
