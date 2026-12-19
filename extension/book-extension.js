import { startBook } from './book.js';
import { rpc } from './shared.js';
import { watchBook } from './ui.js';

const tab = await chrome.tabs.getCurrent();
const bookRequests = new BroadcastChannel('0xtagger-book');
startBook({ rpc, watchBook, manageBooks: true,
  watchPending: listener => chrome.storage.session.onChanged.addListener(listener),
  watchOpen: listener => {
    bookRequests.onmessage = event => {
      if (event.data?.tabId === tab?.id) listener(event.data);
    };
  },
});
