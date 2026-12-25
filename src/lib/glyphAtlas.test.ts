import ts from "typescript";
import { describe, expect, it } from "vitest";
import bundle from "../../node_modules/@xterm/addon-webgl/lib/addon-webgl.mjs?raw";
import atlasSource from "../../node_modules/@xterm/addon-webgl/src/TextureAtlas.ts?raw";
import { repairAtlasAfterMerge } from "./glyphAtlas";

const MAX_PAGES = 16;

interface Page {
  version: number;
  addGlyph(glyph: unknown): void;
}
interface Atlas {
  _pages: Page[];
  _createNewPage(): Page;
}

/** 載入套件真正的 TextureAtlas（只把畫圖用的相依換成空殼），合併邏輯不是自己仿寫的。 */
function loadTextureAtlas(): { prototype: Atlas; maxAtlasPages: number; maxTextureSize: number } {
  const js = ts.transpileModule(atlasSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const noop = () => 0;
  const deps = new Proxy(
    {},
    {
      get: (_, key) => {
        if (key === "__esModule") return true;
        if (key === "throwIfFalsy") return (value: unknown) => value;
        return new Proxy(noop, { get: () => noop });
      },
    },
  );
  const exports: Record<string, unknown> = {};
  new Function("exports", "require", js)(exports, () => deps);
  return exports.TextureAtlas as ReturnType<typeof loadTextureAtlas>;
}

/** 模擬一個分頁：貼圖槽位照 GlyphRenderer 的規則，版本不同才重新上傳。回傳每次畫面用到舊貼圖的次數。 */
function simulate(repair: boolean) {
  const TextureAtlas = loadTextureAtlas();
  TextureAtlas.maxAtlasPages = MAX_PAGES;
  TextureAtlas.maxTextureSize = 4096;
  const context = new Proxy({}, { get: () => () => ({}), set: () => true });
  const listeners: (() => void)[] = [];
  let merges = 0;
  const atlas = Object.assign(Object.create(TextureAtlas.prototype) as Atlas, {
    _document: { createElement: () => ({ width: 0, height: 0, getContext: () => context }) },
    _pages: [] as Page[],
    _activePages: [],
    _textureSize: 512,
    _onAddTextureAtlasCanvas: { fire: () => {} },
    _onRemoveTextureAtlasCanvas: {
      fire: () => {
        for (const listener of listeners) listener();
      },
    },
  });

  const textures = Array.from({ length: MAX_PAGES }, () => ({
    version: -1,
    page: null as Page | null,
  }));
  const webgl = {
    onRemoveTextureAtlasCanvas: (listener: () => void) => {
      listeners.push(listener);
      return { dispose: () => {} };
    },
    _renderer: { _glyphRenderer: { value: { _atlasTextures: textures } } },
  };
  let redraws = 0;
  const frames: (() => void)[] = [];
  if (repair) {
    repairAtlasAfterMerge(
      webgl as unknown as Parameters<typeof repairAtlasAfterMerge>[0],
      () => redraws++,
      (callback) => frames.push(callback),
    );
  }

  let staleDraws = 0;
  for (let i = 0; i < 40; i++) {
    const before = atlas._pages.length;
    const page = atlas._createNewPage();
    if (atlas._pages.length <= before) merges++;
    for (let n = 0; n < 200 + ((i * 37) % 60); n++) {
      page.addGlyph({
        texturePage: atlas._pages.indexOf(page),
        size: { x: 30, y: 34 },
        sizeClipSpace: {},
        texturePosition: { x: 0, y: 0 },
        texturePositionClipSpace: {},
      });
      page.version++;
    }
    atlas._pages.forEach((p, slot) => {
      if (textures[slot].version !== p.version) textures[slot] = { version: p.version, page: p };
    });
    if (atlas._pages.some((p, slot) => textures[slot].page !== p)) staleDraws++;
    for (const frame of frames.splice(0)) frame();
  }
  return { merges, staleDraws, redraws };
}

describe("repairAtlasAfterMerge", () => {
  it("沒有修補時，圖集多次合併後會用到舊貼圖（上游修好後這項會失敗，屆時可移除修補）", () => {
    const { merges, staleDraws } = simulate(false);
    expect(merges).toBeGreaterThan(1);
    expect(staleDraws).toBeGreaterThan(0);
  });

  it("修補後每次都重新載入貼圖，且每次合併只重畫一次", () => {
    const { merges, staleDraws, redraws } = simulate(true);
    expect(merges).toBeGreaterThan(1);
    expect(staleDraws).toBe(0);
    expect(redraws).toBe(merges);
  });

  it("打包後的套件仍保留修補用到的內部欄位名稱", () => {
    for (const name of ["_renderer", "_glyphRenderer", "_atlasTextures"]) {
      expect(bundle).toContain(name);
    }
  });
});
