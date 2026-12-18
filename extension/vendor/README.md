# Local checksum primitive

`keccak.js` bundles only `keccak_256` from MIT-licensed **@noble/hashes 2.4.0**. Its license is in `LICENSE`. There is no runtime package installation, CDN, network lookup, or application build step.

Source: https://github.com/paulmillr/noble-hashes/tree/2.4.0

The npm tarball is `noble-hashes-2.4.0.tgz`, with SHA-512 integrity:

```
sha512-X5XaVWZIBCT7HHZGm5I7ZQXDwLG+bGXuSrMQAW+7Zvl87h1kmc1ZB1VSRJcpUfoUrGQp4Fkoxm5kZ+Ms+aW+eA==
```

To regenerate, extract `sha3.js`, `utils.js`, and `_u64.js` from that tarball into a temporary directory. Add `entry.js` containing:

```js
export { keccak_256 } from './sha3.js';
```

Run pinned esbuild 0.28.2 on that entry with `--bundle --format=esm --platform=browser --target=chrome120 --minify --legal-comments=inline` and the banner `/* @noble/hashes 2.4.0 · Keccak-256 only · MIT · see LICENSE and README.md */`. Write the result here as `keccak.js`. Check it with the official EIP-55 vectors in `tests/checksum.test.js`.

# Local QR codes

`qr.js` bundles `encodeQR` from **qr 0.7.2** under the MIT license in `LICENSE-qr`. Codes are drawn on the device. No QR service receives links or addresses.

Source: https://github.com/paulmillr/qr

The npm tarball is `qr-0.7.2.tgz`, with SHA-512 integrity:

```
sha512-yovYRuacJBJkG9fWSwcB2bKZhr58c04DpOXguDU+rAAoJZdi6/J3DtlomkKqdd1MutIptIK+kigWmT7LKz8y7A==
```

To regenerate, extract the package and create `entry.js` beside the extracted directory with `export { encodeQR } from './package/index.js';`. Bundle with esbuild 0.28.2 using `--bundle --format=esm --minify --legal-comments=inline --platform=browser --target=es2022` and the banner `/* qr 0.7.2 · encodeQR · MIT · see LICENSE-qr and README.md */`.

# Network logos

`chain-logos.js` holds eight network logos from MIT-licensed **@web3icons/core 4.0.58** by 0xa3k5 (https://github.com/0xa3k5/web3icons, `packages/core`). Each is the package's 24×24 SVG with its `web3icons` class and fixed size removed and `aria-hidden="true"` added. Sepolia uses the `mono` Ethereum mark with its fill set to `currentColor`; the rest are `branded`.

The npm tarball is `web3icons-core-4.0.58.tgz`, with SHA-512 integrity:

```
sha512-22a+C1uHAhhEgSfumj0MisJhZty9ldJIemv1p0QeQaEfq8n/RrM3HptNf7MsAJbcq4jhqoDRGMRvYAgbUTytaA==
```

The files are `dist/svgs/networks/branded/{ethereum,base,arbitrum-one,optimism,binance-smart-chain,polygon,gnosis}.svg.js` and `dist/svgs/networks/mono/ethereum.svg.js`.
