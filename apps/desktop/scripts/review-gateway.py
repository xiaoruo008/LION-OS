"""One review task in the bundled Hermes API gateway. No provider credentials."""
import asyncio
import json
import os
from pathlib import Path
import secrets
import socket
import sys
import urllib.request

home = Path.cwd()
sys.path.insert(0, str(Path(sys.executable).parent.parent / 'agent'))
relay = 'http://127.0.0.1:' + str(int(sys.argv[1]))
relay_key = sys.stdin.readline().strip()
gateway_key = secrets.token_hex(32)
os.environ.update(HERMES_HOME=str(home), OPENAI_BASE_URL=relay+'/v1',
                  OPENAI_API_KEY=relay_key, API_SERVER_KEY=gateway_key,
                  HERMES_DISABLE_UPDATE_CHECK='1', HF_HUB_OFFLINE='1')


def local_only(event, args):
    if event == 'socket.connect' and isinstance(args[1], tuple) and args[1][0] != '127.0.0.1':
        raise PermissionError('local only')


sys.addaudithook(local_only)
config = dict(model=dict(provider='custom', default=sys.argv[2], base_url=relay+'/v1', context_length=65536),
              auxiliary=dict(title_generation=dict(enabled=False, model_upgrade_enabled=False)),
              tools=dict(tool_search=False), agent=dict(max_turns=3), platform_toolsets=dict(api_server=['lion_review']),
              memory=dict(memory_enabled=False, user_profile_enabled=False), telemetry=dict(enabled=False))
(home/'config.yaml').write_text(json.dumps(config), encoding='utf8')
from gateway.config import PlatformConfig
from gateway.platforms.api_server import APIServerAdapter
from tools.registry import registry
from hermes_cli.tools_config import _get_platform_tools
import aiohttp


def inspect(args, **kwargs):
    if args:
        raise ValueError('no parameters allowed')
    req = urllib.request.Request(relay+'/inspect', data=b'{}', headers={'Authorization': 'Bearer '+relay_key})
    with urllib.request.urlopen(req, timeout=45) as response:
        return response.read().decode()


schema = dict(name='lion_inspect_cut', description='Verify the current review cut. Read only.',
              parameters=dict(type='object', properties={}, additionalProperties=False))
registry.register(name=schema['name'], toolset='lion_review', schema=schema, handler=inspect)
if _get_platform_tools(config, 'api_server') != {'lion_review'}:
    raise RuntimeError('Invalid scope')


async def run():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    api = APIServerAdapter(PlatformConfig(enabled=True, extra=dict(host='127.0.0.1', port=port, key=gateway_key)))
    if not await api.connect():
        raise RuntimeError('gateway unavailable')
    try:
        body = dict(model='hermes-agent', stream=False, messages=[dict(role='user', content=sys.stdin.readline().strip())])
        async with aiohttp.ClientSession(headers={'Authorization': 'Bearer '+gateway_key}) as client:
            async with client.post(f'http://127.0.0.1:{port}/v1/chat/completions', json=body, allow_redirects=False) as r:
                r.raise_for_status()
                response = await r.json()
                print(json.dumps(dict(type='result', session_id=r.headers.get('X-Hermes-Session-Id'),
                                      text=response['choices'][0]['message']['content'], exit_code=0)), flush=True)
    finally:
        await api.disconnect()


asyncio.run(run())
