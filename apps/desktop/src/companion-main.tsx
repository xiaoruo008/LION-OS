import { createRoot } from 'react-dom/client';
import { CompanionWindow } from './components/CompanionWindow.tsx';
import './styles.css';
import './design-system.css';
import './moonlight.css';
import './companion.css';

const el = document.getElementById('root');
if (!el) throw new Error('#root 缺失（伴侣窗口）');
createRoot(el).render(<CompanionWindow />);
