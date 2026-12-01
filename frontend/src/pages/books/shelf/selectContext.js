import { createContext, useContext } from 'react';

// Library › Select (2026-12-01): while on, a cover click picks the book instead of opening it.
// { selected: Set of ids, toggle(id) } or null.
export const SelectContext = createContext(null);
export const useSelect = () => useContext(SelectContext);
