import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import { useSyncStore } from './stores/useSyncStore';
import './assets/styles/main.css';

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
app.use(router);

// Boot the offline-first sync engine before mounting so connectivity listeners
// and the outbox counters are live as soon as the first view renders.
void useSyncStore(pinia).initialize();

app.mount('#app');
