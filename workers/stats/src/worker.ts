import { WorkerEntrypoint } from 'cloudflare:workers'
import { dashboardPage } from './index'
export { default } from './index'

// This service binding serves the shared static UI only. Data and authorization belong to the caller.
export class DashboardPage extends WorkerEntrypoint {
  async fetch() { return dashboardPage() }
}
