"""Build the optional AV3A module locally using Python 3.11+ and Rust 1.96.
Install wasm32-unknown-unknown first. See THIRD_PARTY.txt for asset terms.
The binary includes reference data and is kept outside the public source tree.
"""
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
import subprocess
import tomllib
from urllib.request import urlopen
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CACHE = ROOT / '.cache'
REV = 'c3dee09e746ce35fef288ce185007f69f9aec14d'
URL = 'https://github.com/1254qwer/avs3a-rust'
SOURCE_HASH = '87638902ed49a37bc74ca9da880170c58881e5069a0cc51e87627d7d17a2ccca'
SERIAL_HASH = '726f9cbb39b58755647c43e25d96cacc16d8653bc109c62791149da250b42613'
VENDOR = CACHE / ('avs3a-wasm-' + REV[:8])
TOOLCHAIN = CACHE / 'rust-wasm-1.96'
OUTPUT = ROOT / 'build' / 'av3a' / 'reprise_av3a.wasm'
TARGET = 'wasm32-unknown-unknown'


def tree_hash(files):
    manifest = b''.join(k.encode() + b'\0' + sha256(data).digest()
                        for k, data in sorted(files.items()))
    return sha256(manifest).hexdigest()


def source_files():
    """Read immutable git objects, never local edits or a working-tree build."""
    local = CACHE / 'avs3a-rust'
    if (local / '.git').exists():
        archive = subprocess.check_output([
            'git', '-c', 'core.autocrlf=false', '-C', local, 'archive', '--format=zip',
            REV, 'Cargo.toml', 'LICENSE', 'src', 'assets'])
        base = ''
    else:
        with urlopen('https://codeload.github.com/1254qwer/avs3a-rust/zip/' + REV,
                     timeout=90) as response:
            archive = response.read()
        base = 'avs3a-rust-' + REV + '/'
    files = {}
    with ZipFile(BytesIO(archive)) as z:
        for name in z.namelist():
            path = name.removeprefix(base)
            if path.endswith('/') or not (path in ('Cargo.toml', 'LICENSE') or
                                          path.startswith(('src/', 'assets/'))):
                continue
            files[path] = z.read(name)
    if tree_hash(files) != SOURCE_HASH:
        raise RuntimeError('Unexpected AV3A source or model hash')
    return files


def prepare():
    """Run the two per-channel passes serially in our existing Web Worker.

    Rayon does not fall back to a single thread for an explicit ThreadPoolBuilder.
    Keep both passes and the ordered allocation of random draws between them.
    """
    cached = {p.relative_to(VENDOR).as_posix(): p.read_bytes()
              for p in VENDOR.rglob('*') if p.is_file()}
    if tree_hash(cached) == SERIAL_HASH:
        return
    files = source_files()
    mc = files['src/mc_core.rs'].decode()
    mc = mc.replace('use rayon::prelude::*;\n', '')
    mc = mc.replace('    neural_pool: rayon::ThreadPool,\n', '')
    mc = mc.replace('            neural_pool,\n', '')
    begin = mc.index('        let neural_pool = ')
    mc = mc[:begin] + mc[mc.index('        Ok(Self {', begin):]
    begin = mc.index('fn neural_worker_count()')
    mc = mc[:begin] + mc[mc.index('impl fmt::Debug for McCoreDecoder', begin):]
    for _ in range(2):
        begin = mc.index('        self.neural_pool.install(|| {')
        closing = '\n        });'
        end = mc.index(closing, begin)
        mc = mc[:begin] + '        {' + mc[mc.index('\n', begin):end] + '\n        }' + mc[end + len(closing):]
    mc = mc.replace('.par_iter_mut()', '.iter_mut()')
    if 'rayon' in mc or 'neural_pool' in mc:
        raise RuntimeError('AV3A serial adaptation incomplete')
    files['src/mc_core.rs'] = mc.encode()
    files['Cargo.toml'] = files['Cargo.toml'].replace(b'rayon = "1.12.0"\n', b'').replace(
        b'license-file = "LICENSE.md"', b'license-file = "LICENSE"')
    if tree_hash(files) != SERIAL_HASH or cached.keys() - files.keys():
        raise RuntimeError('Unexpected AV3A build tree')
    for name, data in files.items():
        dest = VENDOR / name
        if dest.exists():
            if dest.read_bytes() != data:
                raise RuntimeError(f'Unexpected cached AV3A source at {dest}')
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open('xb') as file:
                file.write(data)


def cargo():
    portable = TOOLCHAIN / 'bin' / 'cargo.exe'
    return str(portable) if portable.exists() else 'cargo'


def environment():
    env = os.environ.copy()
    if (TOOLCHAIN / 'bin' / 'cargo.exe').exists():
        env['PATH'] = str(TOOLCHAIN / 'bin') + os.pathsep + env['PATH']
        env['CARGO_HOME'] = str(TOOLCHAIN / 'cargo-home')
        env['CARGO_TARGET_DIR'] = str(TOOLCHAIN / 'target')
    env.setdefault('CARGO_HOME', str(Path.home() / '.cargo'))
    env.setdefault('CARGO_TARGET_DIR', str(CACHE / 'av3a-target'))
    env['CARGO_NET_GIT_FETCH_WITH_CLI'] = 'true'
    env['CARGO_HTTP_MULTIPLEXING'] = 'false'
    env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join([
        '-C', 'link-arg=-zstack-size=16777216', '-C', 'link-arg=--max-memory=201326592',
        '-C', 'target-feature=+simd128', f'--remap-path-prefix={ROOT}=.',
        f'--remap-path-prefix={env["CARGO_HOME"]}=cargo'])
    return env


def notices(env):
    crates = Path(env['CARGO_HOME']) / 'registry' / 'src'
    lines = [
        'Optional AV3A decoder for local testing',
        URL + '/tree/' + REV,
        'The decoder code carries the MIT license below. The local WebAssembly build',
        'replaces the two Rayon passes with serial iterators in a private build copy.',
        'No upstream audio fixture is required or included in this module.',
        '',
        'KEMAR diffuse-field equalized head-related impulse responses (selected directions)',
        'Copyright 1994 by the MIT Media Laboratory.',
        'Bill Gardner and Keith Martin, HRTF Measurements of a KEMAR Dummy-Head Microphone,',
        'MIT Media Laboratory, 1994. https://sound.media.mit.edu/resources/KEMAR.html',
        'It is provided free with no restrictions on use, provided the authors are cited',
        'when the data is used in any research or commercial application.',
        '',
        'Reference assets have separate licensing considerations.',
        'The upstream asset notes identify the embedded avs3a_hyper_model.bin as',
        'subject to the UWA Code Sharing Policy. The normative tables are also',
        'derived from reference materials. No additional rights to redistribute',
        'these data are granted by the Reprise MIT license.',
        URL + '/blob/' + REV + '/assets/README.md',
        'https://theuwa.com/tech/faq_en.html',
        '', 'avs3a 0.1.0', (VENDOR / 'LICENSE').read_text('utf8').strip(), '',
        'Rust dependencies (MIT terms reproduced below)', '']
    lock = tomllib.loads((HERE / 'Cargo.lock').read_text('utf8'))
    apache = None
    for pkg in lock['package']:
        if 'checksum' not in pkg:
            continue
        name = pkg['name'] + '-' + pkg['version']
        package = next(crates.glob('*/' + name))
        terms = tomllib.loads((package / 'Cargo.toml').read_text('utf8'))['package']['license']
        if 'MIT' not in terms or 'Apache-2.0' not in terms:
            raise RuntimeError(f'Check the license of {name}')
        if not apache:
            apache = next(package.glob('LICENSE-APACHE*')).read_text('utf8').strip()
        license_file = next(package.glob('LICENSE-MIT*'))
        lines.extend([name + ' (' + terms + ')', license_file.read_text('utf8').strip(), ''])
    if apache:
        lines.extend(['Apache License 2.0 alternative for the Rust dependencies', '', apache, ''])
    return '\n'.join(lines).encode()


def write_output(path, data):
    if path.exists() and path.read_bytes() == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def main():
    if sha256((HERE/'kemar.bin').read_bytes()).hexdigest() != (
            'e0de8802317862f70a13c09a1f87e3a9dbba8f574627f3edbabd68e73a257845'):
        raise RuntimeError('Unexpected KEMAR responses. Recreate with kemar.py and MIT diffuse.zip')
    prepare()
    env = environment()
    subprocess.run([cargo(), 'build', '--release', '--locked', '--manifest-path', HERE / 'Cargo.toml',
                    '--target', TARGET], cwd=ROOT, env=env, check=True)
    wasm = Path(env['CARGO_TARGET_DIR']) / TARGET / 'release' / OUTPUT.name
    data = wasm.read_bytes()
    if not data.startswith(b'\0asm\x01\0\0\0'):
        raise RuntimeError('Expected a WebAssembly module')
    write_output(HERE / 'THIRD_PARTY.txt', notices(env))
    write_output(OUTPUT, data)
    print(OUTPUT, len(data), sha256(data).hexdigest())


if __name__ == '__main__':
    main()
