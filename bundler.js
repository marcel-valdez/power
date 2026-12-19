// !/usr/bin/env node
// jshint esversion: 8


const rollup = require('rollup');
const resolve = require('@rollup/plugin-node-resolve');
const commonjs = require('@rollup/plugin-commonjs');
const terser = require('@rollup/plugin-terser');



async function build({ infile, outfile }) {
  const bundle = await rollup.rollup({
    input: infile,
    plugins: [
      resolve({ browser: true }),
      commonjs(),
      terser()
    ]
  });

  return bundle.write({
    file: outfile,
    format: 'es',
    compact: true
  });
}

module.exports = build;