import test from 'node:test';
import assert from 'node:assert/strict';
import {directorCommand, directorDictation, selectedFilm} from '../apps/desktop/src/director-commands.ts';
test('specific transcription error stays confined to a single request',()=>{
 assert.equal(directorCommand(directorDictation('帮我交给建硬。')),'draft');
 assert.equal(directorCommand('交给CapCut'),'draft');
 assert.equal(directorCommand('不要交给剪映。'),undefined);
 assert.equal(directorDictation('商品名字叫建硬。'),'商品名字叫建硬。');
 assert.equal(directorCommand('帮我交给建硬'),undefined);
 assert.equal(directorCommand('帮我交给剪映并发布'),undefined);
});
test('history belongs to the current set only',()=>{
 assert.equal(selectedFilm([21,20],0,true),20);
 assert.equal(selectedFilm([21,20],20,true),undefined);
 assert.equal(selectedFilm([],21),undefined);
 assert.equal(selectedFilm([22,21],19),22);
 assert.equal(directorCommand('继续刚才的工作。'),'latest');
 assert.equal(directorCommand('撤销。'),'previous');
 assert.equal(directorCommand('记住这个商品结构。'),'evidence');
});
