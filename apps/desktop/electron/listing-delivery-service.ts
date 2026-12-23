/**
 * LOOP-IMPERFECTION-01 · P4
 * Amazon 交付目录真实生成：创建 9 层文件夹、复制已登记的真实资产、生成清单。
 *
 * 纪律：
 * - 没有真实资产的位置标记 MISSING，不放占位图、不伪造生成结果。
 * - 客户可见文件名使用交付位语义名，不含内部 ID。
 * - 只复制项目内已登记资产（调用方已做路径白名单校验）。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const DELIVERY_FOLDERS = [
  '01_Originals', '02_Product_Truth', '03_Competitor_References',
  '04_Listing_Images', '05_Aplus', '06_Candidates', '07_Reviews',
  '08_Final', '09_Reports',
] as const;

export interface DeliveryAssetInput {
  readonly assetId: string;
  readonly slotId: string;
  readonly group: 'LISTING' | 'APLUS';
  readonly absPath: string;
  readonly ext: string;
  readonly digest: string;
}

export interface DeliveryResult {
  readonly root: string;
  readonly folders: readonly string[];
  readonly written: readonly { readonly slotId: string; readonly relPath: string; readonly bytes: number }[];
  readonly missing: readonly string[];
  readonly manifestPath: string;
}

function safeSegment(value: string): string {
  // 先去掉路径穿越字符，再替换非法字符；不允许前导点号形成 .. 或隐藏目录。
  const cleaned = value.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').trim();
  return cleaned || '未命名';
}

/**
 * 生成交付目录。sourceDir 为该项目的资产根，destRoot 为交付根（调用方限定在应用数据目录内）。
 */
export async function buildDelivery(
  destRoot: string,
  customer: string,
  brand: string,
  product: string,
  assets: readonly DeliveryAssetInput[],
): Promise<DeliveryResult> {
  const root = path.join(destRoot, 'Customer', safeSegment(customer), safeSegment(brand), safeSegment(product));
  await fsp.mkdir(root, { recursive: true });
  for (const folder of DELIVERY_FOLDERS) {
    await fsp.mkdir(path.join(root, folder), { recursive: true });
  }

  const written: Array<{ slotId: string; relPath: string; bytes: number }> = [];
  const missing: string[] = [];

  for (const asset of assets) {
    if (!fs.existsSync(asset.absPath)) {
      missing.push(asset.slotId);
      continue;
    }
    const folder = asset.group === 'LISTING' ? '04_Listing_Images' : '05_Aplus';
    const ext = safeSegment(asset.ext).replace(/^\./, '') || 'png';
    const fileName = `${asset.slotId}.${ext}`;
    const dest = path.join(root, folder, fileName);
    await fsp.copyFile(asset.absPath, dest);
    written.push({
      slotId: asset.slotId,
      relPath: path.relative(root, dest).replace(/\\/g, '/'),
      bytes: fs.statSync(dest).size,
    });
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    customer: safeSegment(customer),
    brand: safeSegment(brand),
    product: safeSegment(product),
    note: '本清单只记录真实存在的文件；MISSING 项表示该交付位尚未生成，未使用占位图。',
    folders: DELIVERY_FOLDERS,
    written,
    missing,
  };
  const manifestPath = path.join(root, '09_Reports', 'delivery-manifest.json');
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');

  return { root, folders: DELIVERY_FOLDERS, written, missing, manifestPath };
}
