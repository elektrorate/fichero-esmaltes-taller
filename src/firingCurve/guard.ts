// Registro simple para que App.tsx pueda consultar si hay cambios sin guardar
// antes de navegar fuera de la sección (evita perder una curva sin avisar).
// Vive aparte de FiringCurveView para que esa vista se pueda cargar bajo
// demanda sin arrastrarla al paquete inicial.
export const firingCurveGuard: {
  check: () => boolean;
} = {
  check: () => true,
};
