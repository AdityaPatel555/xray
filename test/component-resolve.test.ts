import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { generateClientScript } from "../src/client/inject.js";
import type { UiActionEvent } from "../src/types.js";

interface MockElement {
  nodeType: number;
  tagName: string;
  id?: string;
  className?: string;
  innerText?: string;
  textContent?: string;
  parentElement: MockElement | null;
  getAttribute: (name: string) => string | null;
  closest: (selector: string) => MockElement | null;
  [key: string]: unknown;
}

function makeEl(
  tagName: string,
  props: Partial<MockElement> = {},
  parentElement: MockElement | null = null,
): MockElement {
  const attrs = new Map<string, string>();
  const el: MockElement = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    parentElement,
    getAttribute: (name) => attrs.get(name) ?? null,
    closest: (selector) => {
      let cur: MockElement | null = el;
      const parts = selector.split(",").map((s) => s.trim().toLowerCase());
      while (cur) {
        const tag = cur.tagName.toLowerCase();
        if (parts.includes(tag)) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
    ...props,
  };
  return el;
}

function createSandbox() {
  const docListeners = new Map<string, (ev: unknown) => void>();
  const winListeners = new Map<string, (ev: unknown) => void>();
  const capturedBatches: Array<{ events: UiActionEvent[] }> = [];

  const mockFetch = async (_input: unknown, init?: { body?: string }) => {
    if (init?.body) {
      capturedBatches.push(JSON.parse(init.body) as { events: UiActionEvent[] });
    }
    return { ok: true, status: 204 };
  };

  const windowObj = {
    fetch: mockFetch,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      winListeners.set(type, fn);
    },
  };

  const sandbox = {
    window: windowObj,
    document: {
      visibilityState: "visible",
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        docListeners.set(type, fn);
      },
    },
    location: {
      origin: "http://127.0.0.1:4100",
      href: "http://127.0.0.1:4100/checkout",
      pathname: "/checkout",
      search: "",
      hash: "",
    },
    navigator: {},
    history: {
      pushState: () => {},
    },
    URL,
    Headers,
    console: {
      error: () => {},
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  vm.runInNewContext(generateClientScript(), sandbox);

  const clickAndCollect = (target: MockElement): UiActionEvent => {
    capturedBatches.length = 0;
    const onClick = docListeners.get("click");
    if (!onClick) {
      throw new Error("click listener was not registered");
    }
    onClick({ target });
    const onPageHide = winListeners.get("pagehide");
    if (!onPageHide) {
      throw new Error("pagehide listener was not registered");
    }
    onPageHide({});
    const lastBatch = capturedBatches[capturedBatches.length - 1];
    const event = lastBatch?.events.find((e) => e.kind === "ui_action");
    if (!event) {
      throw new Error("expected ui_action event to be flushed");
    }
    return event;
  };

  return { clickAndCollect };
}

describe("client dev-mode component resolution", () => {
  it("resolves React fiber component names across Fragment/Provider wrappers, forwardRef, memo, and _debugSource", () => {
    const { clickAndCollect } = createSandbox();

    function PayButton() {}
    const hostFiber = {
      type: "button",
      _debugSource: {
        fileName: "C:\\Users\\dev\\app\\src\\components\\PayButton.tsx",
        lineNumber: 42,
      },
      return: {
        type: { displayName: "Fragment" },
        return: {
          type: { displayName: "Provider" },
          return: {
            type: { displayName: "Suspense" },
            return: {
              type: PayButton,
              return: null,
            },
          },
        },
      },
    };
    const btn = makeEl("button", {
      id: "pay-btn",
      innerText: "Pay $49",
      __reactFiber$abc123: hostFiber,
    });
    const span = makeEl("span", { innerText: "Pay $49" }, btn);
    const ev = clickAndCollect(span);
    expect(ev.component).toBe("PayButton");
    expect(ev.componentFile).toBe("src/components/PayButton.tsx:42");

    function ForwardedCard() {}
    const memoForwardFiber = {
      type: "button",
      return: {
        type: {
          // React.memo wrapping React.forwardRef
          type: {
            render: ForwardedCard,
          },
        },
        _debugSource: {
          fileName: "file:///home/dev/proj/src/ui/ForwardedCard.tsx",
          lineNumber: 19,
        },
        return: null,
      },
    };
    const wrappedBtn = makeEl("button", {
      id: "card-btn",
      __reactFiber$wrap: memoForwardFiber,
    });
    const wrappedEv = clickAndCollect(wrappedBtn);
    expect(wrappedEv.component).toBe("ForwardedCard");
    expect(wrappedEv.componentFile).toBe("src/ui/ForwardedCard.tsx:19");
  });

  it("falls back to React 19 _debugStack when _debugSource is missing", () => {
    const { clickAndCollect } = createSandbox();

    function CheckoutCta() {}
    const hostFiber = {
      type: "button",
      return: {
        type: CheckoutCta,
        _debugStack: {
          stack: [
            "Error: react-stack-top-frame",
            "    at jsxDEV (node_modules/react/jsx-dev-runtime.js:10:5)",
            "    at CheckoutCta (http://localhost:5173/src/components/CheckoutCta.tsx?v=123:28:11)",
          ].join("\n"),
        },
        return: null,
      },
    };
    const btn = makeEl("button", {
      id: "cta",
      __reactInternalInstance$legacy: hostFiber,
    });
    const ev = clickAndCollect(btn);
    expect(ev.component).toBe("CheckoutCta");
    expect(ev.componentFile).toBe("src/components/CheckoutCta.tsx:28:11");
  });

  it("resolves Vue 3 (__vueParentComponent) skipping Transition wrappers and Vue 2 (__vue__)", () => {
    const { clickAndCollect } = createSandbox();

    const vue3Btn = makeEl("button", {
      id: "vue3-btn",
      __vueParentComponent: {
        type: { name: "Transition" },
        parent: {
          type: {
            __name: "BillingForm",
            __file: "/Users/alice/web/src/components/BillingForm.vue",
          },
          parent: null,
        },
      },
    });
    const vue3Ev = clickAndCollect(vue3Btn);
    expect(vue3Ev.component).toBe("BillingForm");
    expect(vue3Ev.componentFile).toBe("src/components/BillingForm.vue");

    const vue2Btn = makeEl("button", {
      id: "vue2-btn",
      __vue__: {
        $options: {
          _componentTag: "legacy-pay",
          __file: "C:\\work\\app\\src\\views\\LegacyPay.vue",
        },
      },
    });
    const vue2Ev = clickAndCollect(vue2Btn);
    expect(vue2Ev.component).toBe("legacy-pay");
    expect(vue2Ev.componentFile).toBe("src/views/LegacyPay.vue");
  });

  it("resolves Svelte __svelte_meta including SvelteKit +page.svelte parent directory naming", () => {
    const { clickAndCollect } = createSandbox();

    const svelteBtn = makeEl("button", {
      id: "svelte-btn",
      __svelte_meta: {
        loc: {
          file: "C:\\repo\\src\\components\\PayButton.svelte",
          line: 18,
        },
      },
    });
    const svelteEv = clickAndCollect(svelteBtn);
    expect(svelteEv.component).toBe("PayButton");
    expect(svelteEv.componentFile).toBe("src/components/PayButton.svelte:18");

    const kitParent = makeEl("div", {
      __svelte_meta: {
        loc: {
          file: "/workspace/src/routes/checkout/+page.svelte",
          line: 55,
        },
      },
    });
    const kitBtn = makeEl("button", { id: "kit-btn" }, kitParent);
    const kitEv = clickAndCollect(kitBtn);
    expect(kitEv.component).toBe("checkout/+page");
    expect(kitEv.componentFile).toBe("src/routes/checkout/+page.svelte:55");
  });

  it("omits component fields on plain HTML nodes and swallows hostile getters safely", () => {
    const { clickAndCollect } = createSandbox();

    const plainBtn = makeEl("button", { id: "plain-btn", innerText: "Go" });
    const plainEv = clickAndCollect(plainBtn);
    expect(plainEv.target).toBe("button#plain-btn");
    expect(plainEv.component).toBeUndefined();
    expect(plainEv.componentFile).toBeUndefined();

    const hostileBtn = makeEl("button", { id: "hostile-btn" });
    Object.defineProperty(hostileBtn, "__reactFiber$boom", {
      enumerable: true,
      get() {
        throw new Error("denied");
      },
    });
    Object.defineProperty(hostileBtn, "__vueParentComponent", {
      enumerable: true,
      get() {
        throw new Error("denied");
      },
    });
    const hostileEv = clickAndCollect(hostileBtn);
    expect(hostileEv.target).toBe("button#hostile-btn");
    expect(hostileEv.component).toBeUndefined();
    expect(hostileEv.componentFile).toBeUndefined();
  });
});
