import test from 'node:test';
import assert from 'node:assert/strict';
import {boundPhoto,requireCutConfirmation,referenceIds} from '../apps/desktop/electron/comfyui.ts';

test('product photo must belong to the exact project and SKU',()=>{
 const image={projectId:'p',assetId:'i',skuId:'a',kind:'IMAGE',role:'PRODUCT_REFERENCE'};
 assert(boundPhoto(image,'p','a',[]));
 assert(!boundPhoto(image,'q','a',['i']));
 assert(!boundPhoto(image,'p','b',['i']));
 assert(!boundPhoto({...image,role:'AI_IMAGE'},'p','a',['i']));
});
test('project attachments require explicit original assignment to the current product',()=>{
 const a={projectId:'p',assetId:'i',skuId:null,kind:'image',role:'workbench_attachment'};
 assert(boundPhoto(a,'p','a',referenceIds('["i"]')));
 assert(!boundPhoto(a,'p','a',referenceIds('bad')));
 assert(!boundPhoto({...a,skuId:'b'},'p','a',['i']));
});
test('a mask confirmation cannot follow a changed asset, model, SKU, or mask',()=>{
 const m={key:'scope',maskHash:'two'};
 assert.throws(()=>requireCutConfirmation(m));
 assert.throws(()=>requireCutConfirmation(m,'other:two'));
 assert.throws(()=>requireCutConfirmation(m,'scope:one'));
 requireCutConfirmation(m,'scope:two');
});
