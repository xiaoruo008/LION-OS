import {createRequire} from 'node:module';
const {globalShortcut,app}=createRequire(import.meta.url)('electron') as typeof import('electron');
let shortcut='';
let wakeTarget:Electron.BrowserWindow|null=null;
export function bindWake(win:Electron.BrowserWindow|null,key:string){
 if(!win||win.isDestroyed()||!/^Control\+Alt\+[A-Z]$/.test(key))return false;
 if(key===shortcut&&globalShortcut.isRegistered(key)){wakeTarget=win;return true}
 let last=0;
 if(!globalShortcut.register(key,()=>{
   const win=wakeTarget;
   if(key!==shortcut||!win||win.isDestroyed()||Date.now()-last<500)return;
   last=Date.now();if(win.isMinimized())win.restore();win.show();win.focus();win.webContents.send('lion:wake',key)
 }))return false;
 if(shortcut&&shortcut!==key)globalShortcut.unregister(shortcut);
 wakeTarget=win;shortcut=key;return true
}
app.once('will-quit',()=>{wakeTarget=null;if(shortcut)globalShortcut.unregister(shortcut)});

