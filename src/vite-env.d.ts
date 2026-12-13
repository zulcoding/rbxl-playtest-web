declare module '*.luau?raw' {
  const source: string;
  export default source;
}

declare module '*.obj?url' {
  const url: string;
  export default url;
}
