// Vite's `?worker` imports: a constructor for a module worker.
declare module '*?worker' {
  const WorkerConstructor: new () => Worker;
  export default WorkerConstructor;
}
