import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { Landing } from '../routes/Landing';

/** The landing page as plain HTML. Called at build time (scripts/prerender.mjs) and by the dev server. */
export function render(): string {
  return renderToStaticMarkup(<MemoryRouter><Landing /></MemoryRouter>);
}
