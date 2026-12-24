import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/alfa-slab-one';
import '@fontsource/rubik/500.css';
import '@fontsource/rubik/700.css';
import '@fontsource/zcool-qingke-huangyou';
import './tokens.css';
import { App } from './App';
import { countVisit } from './visit';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
countVisit(); // after the render, so blocked browser storage can't blank the page
