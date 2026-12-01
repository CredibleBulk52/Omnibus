import { createContext, useContext } from 'react';

// The shelf a cover stands on, when it is one of the reader's shelves (ShelfPage): its ⋮ then offers "Remove from
// this shelf" for books added on their own. null everywhere else.
export const ShelfContext = createContext(null);
export const useShelf = () => useContext(ShelfContext);
