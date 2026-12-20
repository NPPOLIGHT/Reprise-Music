import {android} from './native.ts'

// The native PCM path is a host capability, independent of saved sound settings.
let available=false
export function directMode():boolean {return available}
export function enableDirect():void {if(android)available=true}
