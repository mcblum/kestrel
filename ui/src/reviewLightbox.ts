import { createContext, useContext } from 'react';

export const ReviewLightboxContext = createContext<{
  open: (card: string) => void;
  active: string | null;
} | null>(null);

export const useReviewLightbox = () => useContext(ReviewLightboxContext);
