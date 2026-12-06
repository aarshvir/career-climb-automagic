import type { ComponentType } from 'react';
import type { DropOffSurveyProps } from '@/components/DropOffSurvey';

/**
 * The questionnaire card's code is its own chunk. It is fetched ahead of time, only for a signed-in person standing on a page that could lead to a question, and the
 * card on the next page is drawn only when the code has already arrived. If the fetch fails, or has not finished, nothing is drawn and nothing else on the page is
 * affected: no spinner, no retry, no error.
 */
export type FeedbackCard = ComponentType<DropOffSurveyProps>;
type Loader = () => Promise<{ default: FeedbackCard }>;
const defaultLoader: Loader = () => import('@/components/DropOffSurvey');
let loader: Loader = defaultLoader;
let card: FeedbackCard | null = null;
let state: 'idle' | 'loading' | 'failed' = 'idle';

export function warmFeedbackCard(): void {
  if (card || state !== 'idle') return;
  state = 'loading';
  try {
    void loader().then(module => { card = module.default; state = 'idle'; }, () => { state = 'failed'; });
  } catch { state = 'failed'; }
}
export const loadedFeedbackCard = (): FeedbackCard | null => card;
export const feedbackCardFailed = (): boolean => state === 'failed';
/** Tests only: replaces the loader (or restores the real one) and forgets what was loaded. */
export function resetFeedbackCardForTests(next?: Loader, loaded: FeedbackCard | null = null) { loader = next ?? defaultLoader; card = loaded; state = 'idle'; }
