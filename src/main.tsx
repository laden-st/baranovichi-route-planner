import { render } from '@solidjs/web';
import { App } from './App';
import './styles/app.css';

const root = document.getElementById('root');
if (!root) throw new Error('Element #root not found');
render(() => <App />, root);
