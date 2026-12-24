import type { Config } from "./config.ts";
import type { EventBus } from "./events.ts";
import type { Auth } from "./http/auth.ts";
import type { Dispatcher } from "./notify/dispatcher.ts";
import type { OracleGateway } from "./oracle/gateway.ts";
import type { Poller } from "./poller.ts";
import type { Scheduler } from "./scheduler.ts";
import type { Store } from "./store/store.ts";
import type { TaskRunner } from "./tasks/runner.ts";

/** What the routes work with. */
export interface Services {
  config: Config;
  store: Store;
  db: OracleGateway;
  bus: EventBus;
  runner: TaskRunner;
  scheduler: Scheduler;
  dispatcher: Dispatcher;
  poller: Poller;
  auth: Auth;
}
