import test from 'node:test';
import assert from 'node:assert/strict';
import {supportOriginal,SUPPORT_FILE_LIMIT} from '../src/modules/materials/evidence-domain.js';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=';
const pdf=Buffer.from('%PDF-1.4\nSample evidence envelope\n%%EOF').toString('base64');
test('Support originals retain their exact bytes and deterministic checksum',()=>{const file=supportOriginal({name:'inspection.png',base64:png});assert.equal(file.mime,'image/png');assert.equal(file.bytes.toString('base64'),png);assert.equal(file.sha256,supportOriginal({name:'same.png',base64:png}).sha256);assert.equal(file.sha256.length,64);});
test('HTML, noncanonical base64 and path filenames cannot be retained as support originals',()=>{for(const file of [{name:'proof.html',base64:Buffer.from('<html>not evidence</html>').toString('base64')},{name:'../proof.png',base64:png},{name:'proof.png',base64:png+'='},{name:'proof\u007f.png',base64:png}])assert.throws(()=>supportOriginal(file));});
test('Support originals are limited to two megabytes before storage',()=>{assert.throws(()=>supportOriginal({name:'oversized.pdf',base64:Buffer.alloc(SUPPORT_FILE_LIMIT+1).toString('base64')}));});
test('Truncated PDF and PNG evidence is refused',()=>{assert.equal(supportOriginal({name:'report.pdf',base64:pdf}).mime,'application/pdf');for(const [name,bytes] of [['missing-end.pdf',Buffer.from('%PDF-1.4\nmissing EOF')],['truncated.png',Buffer.from(png,'base64').subarray(0,40)]])assert.throws(()=>supportOriginal({name,base64:bytes.toString('base64')}));});
