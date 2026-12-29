import { mountPortraitSurface } from './lib/portrait-surface';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './mobile.css';
if (!mountPortraitSurface()) createRoot(document.getElementById('root')!).render(<App />);
