import { createRoot } from 'react-dom/client';
import { CreationWorkspace as App } from './CreationWorkspace.tsx';
import './creation.css';

const el = document.getElementById('root');
if (!el) throw new Error('#root 缺失');
createRoot(el).render(<App />);
