const menu=document.querySelector('details');
if(menu){
 const sync=()=>{menu.open=window.innerWidth>800};
 sync();window.addEventListener('resize',sync);
 const input=menu.querySelector('input');
 input.oninput=()=>{for(const a of menu.querySelectorAll('a'))a.hidden=!a.dataset.search.includes(input.value.trim().toLowerCase())};
}
for(const item of document.querySelectorAll('video'))item.onplay=()=>{for(const v of document.querySelectorAll('video'))if(v!==item)v.pause()};
