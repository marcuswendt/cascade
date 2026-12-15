import { mount } from 'svelte';
import App from './App.svelte';
import './editor/theme.css';
import { startThemeController } from './editor/themeController';
import { startFrozenStudio } from './editor/frozenStudio';
import { initializeNodeLibraries } from './nodes/initializeLibraries';

// Initialize application
async function init() {
  // Resolve the theme before the first paint so a dark Studio never flashes light
  startThemeController();
  // A frozen export answers the server calls from its manifest; it must be in place before anything fetches.
  await startFrozenStudio();

  // Initialize node libraries (async - enables code splitting)
  await initializeNodeLibraries();

  // Mount app after libraries are ready
  mount(App, {
    target: document.getElementById('app')!
  });
}

init();
