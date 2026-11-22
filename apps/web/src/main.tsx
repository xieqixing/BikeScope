import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('缺少 #root 挂载点，无法启动 BikeScope v2 前端。');
}

createRoot(container).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
