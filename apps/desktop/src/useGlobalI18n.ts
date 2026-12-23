/**
 * 全局固定 UI 文案翻译器（LOOP27.1-FINAL）。
 *
 * 只翻译 UI_DICT 白名单里的精确文本节点；商品名 / SKU / URL / 用户输入 /
 * 评论 / 字幕等动态业务内容不翻译，保留原文。
 * English 模式：中文 UI 文案 → 英文；中文模式：英文 → 中文。
 * 用 MutationObserver 处理 React 重新渲染后的节点，幂等且不改 React 状态。
 */
import { useEffect, useRef } from 'react';
import { UI_DICT, buildReverse, type Lang } from './i18n.ts';

const zhToEn = buildReverse(UI_DICT, 'zh', 'en');
const enToZh = buildReverse(UI_DICT, 'en', 'zh');

export function useGlobalI18n(lang: Lang): void {
  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    const map = lang === 'en' ? zhToEn : enToZh;
    let busy = false;

    const translate = () => {
      if (busy) return;
      busy = true;
      // 只处理叶子文本节点：元素直接包含单个文本且文本在白名单中。
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const raw = node.textContent?.trim() ?? '';
        const target = map.get(raw);
        if (target && node.textContent !== target) {
          node.textContent = node.textContent!.replace(raw, target);
        }
      }
      busy = false;
    };

    translate();
    const observer = new MutationObserver(() => { translate(); });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    // 语言切换后页面可能需要一次额外刷新
    const timer = window.setTimeout(translate, 300);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [lang]);
}
