import {
  Component,
  provideZonelessChangeDetection,
  type Signal,
  signal,
  type WritableSignal,
} from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import {
  injectAuth,
  Protect,
  provideMultivrs,
  SignedIn,
  SignedOut,
  SignInButton,
  UserButton,
} from "../src";
import { injectLive } from "../src/data";

export const room: WritableSignal<string> = signal("a");
export const heard: string[] = [];

/** Stands in for a query: it answers with its own name. */
const query = (name: string) => ({
  key: name,
  live(listener: (rows: string[]) => void) {
    heard.push(`watch ${name}`);
    listener([name]);
    return {
      preview: <Result>(saving: Promise<Result>) => saving,
      stop: () => void heard.push(`stop ${name}`),
    };
  },
});

@Component({
  imports: [Protect, SignedIn, SignedOut, SignInButton, UserButton],
  selector: "app-root",
  template: `
    <button class="go" *mvSignedOut mvSignInButton returnTo="/home">Sign in</button>
    <p *mvSignedIn>members only</p>
    <p *mvProtect="{ role: 'admin' }; else no">admins</p>
    <ng-template #no>not admin</ng-template>
    <i>{{ auth.user()?.name ?? "nobody" }}</i>
    <b>{{ rows()?.join() }}</b>
    <mv-user-button [showName]="true" />
  `,
})
class App {
  protected readonly auth = injectAuth();
  protected readonly rows: Signal<string[] | null> = injectLive(() => query(room())).rows;
}

export const start = () =>
  bootstrapApplication(App, {
    providers: [provideZonelessChangeDetection(), provideMultivrs()],
  });
