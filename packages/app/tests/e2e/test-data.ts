// Where this e2e run keeps its data. Each run gets its own folder, by port, cleared when the run
// starts (global-setup.ts), so goals from earlier runs never pile up and runs on other ports never mix.
export const TEST_DATA = process.env.GOAAL_TEST_DATA_DIR ?? `.test-data/run-${process.env.PLAYWRIGHT_PORT || 4175}`;

export const PORT = Number(process.env.PLAYWRIGHT_PORT || 4175);
export const BASE_URL = `http://localhost:${PORT}`;
// The built files as goaal.app serves them, for the tests of the website's own pages.
export const SITE_PORT = PORT + 1000;
export const SITE_URL = `http://localhost:${SITE_PORT}`;
