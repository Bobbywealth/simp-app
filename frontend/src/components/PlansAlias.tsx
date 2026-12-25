import { Navigate, useLocation } from 'react-router-dom';

/** Preserve old Discover and Explore bookmarks and query/hash when entering the canonical Plans feed. */
export function PlansAlias() {
  const location = useLocation();
  return <Navigate to={{ pathname: '/experiences', search: location.search, hash: location.hash }} replace />;
}
