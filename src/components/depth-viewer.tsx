import { useEffect, useRef, useState } from 'react'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import { Checkbox } from '@/components/ui/checkbox'

export function useDepthVisualization() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [isXRSupported, setIsXRSupported] = useState(false)
  const [isSessionActive, setIsSessionActive] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [depthRange, setDepthRange] = useState([0.5, 10])
  const [useColorMapping, setUseColorMapping] = useState(true)

  const [depthMin, depthMax] = depthRange

  const glRef = useRef<WebGL2RenderingContext | null>(null)
  const xrSessionRef = useRef<XRSession | null>(null)
  const xrRefSpaceRef = useRef<XRReferenceSpace | null>(null)
  const frameCountRef = useRef(0)

  // Cache shader program, VAO and locations
  const shaderProgramRef = useRef<WebGLProgram | null>(null)
  const vaoRef = useRef<WebGLVertexArrayObject | null>(null)
  const uniformLocationsRef = useRef<{
    depthTexture: WebGLUniformLocation | null
    depthMin: WebGLUniformLocation | null
    depthMax: WebGLUniformLocation | null
    useColorMapping: WebGLUniformLocation | null
    rawValueToMeters: WebGLUniformLocation | null
  }>({
    depthTexture: null,
    depthMin: null,
    depthMax: null,
    useColorMapping: null,
    rawValueToMeters: null,
  })
  const vertexBufferRef = useRef<WebGLBuffer | null>(null)

  useEffect(() => {
    checkXRSupport()
    initWebGL()
    return () => {
      if (xrSessionRef.current) {
        xrSessionRef.current.end().catch(() => {})
      }
    }
  }, [])

  // === React-state-driven uniform updates ===
  useEffect(() => {
    const gl = glRef.current
    const program = shaderProgramRef.current
    const u = uniformLocationsRef.current
    if (!gl || !program || !u.depthMin) return
    gl.useProgram(program)
    gl.uniform1f(u.depthMin, depthMin)
  }, [depthMin])

  useEffect(() => {
    const gl = glRef.current
    const program = shaderProgramRef.current
    const u = uniformLocationsRef.current
    if (!gl || !program || !u.depthMax) return
    gl.useProgram(program)
    gl.uniform1f(u.depthMax, depthMax)
  }, [depthMax])

  useEffect(() => {
    const gl = glRef.current
    const program = shaderProgramRef.current
    const u = uniformLocationsRef.current
    if (!gl || !program || !u.useColorMapping) return
    gl.useProgram(program)
    gl.uniform1i(u.useColorMapping, useColorMapping ? 1 : 0)
  }, [useColorMapping])

  const checkXRSupport = async () => {
    if (!navigator.xr) {
      setError('WebXR not supported in this browser')
      return
    }

    try {
      const supported = await navigator.xr.isSessionSupported('immersive-ar')
      setIsXRSupported(supported)
      if (!supported) {
        setError('Immersive AR not supported')
      }
    } catch (err) {
      setError('Error checking XR support: ' + (err as Error).message)
    }
  }

  const initWebGL = () => {
    if (!canvasRef.current) return

    const gl = canvasRef.current.getContext('webgl2', { xrCompatible: true })
    if (!gl) {
      setError('WebGL 2.0 not supported')
      return
    }

    glRef.current = gl

    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)

    gl.viewport(0, 0, canvasRef.current.width, canvasRef.current.height)

    initShaders(gl)

    // set initial uniform values once program/locations are ready
    const u = uniformLocationsRef.current
    if (shaderProgramRef.current) {
      gl.useProgram(shaderProgramRef.current)
      if (u.depthMin) gl.uniform1f(u.depthMin, depthMin)
      if (u.depthMax) gl.uniform1f(u.depthMax, depthMax)
      if (u.useColorMapping) gl.uniform1i(u.useColorMapping, useColorMapping ? 1 : 0)
      if (u.depthTexture) gl.uniform1i(u.depthTexture, 0) // sampler -> texture unit 0
    }
  }

  const initShaders = (gl: WebGL2RenderingContext) => {
    const vertexShader = createShader(
      gl,
      gl.VERTEX_SHADER,
      `#version 300 es
      in vec2 a_position;
      in vec2 a_texCoord;
      out vec2 v_texCoord;
      void main() {
        gl_Position = vec4(a_position, 0.0, 1.0);
        // Rotate texture coordinates 90 degrees clockwise
        // Original: (u,v) -> Rotated 90° CW: (v, 1-u)
        v_texCoord = vec2(a_texCoord.y, 1.0 - a_texCoord.x);
      }
    `,
    )

    const fragmentShader = createShader(
      gl,
      gl.FRAGMENT_SHADER,
      `#version 300 es
      precision mediump float;
      uniform sampler2D u_depthTexture;
      uniform float u_depthMin;
      uniform float u_depthMax;
      uniform bool u_useColorMapping;
      uniform float u_rawValueToMeters;
      in vec2 v_texCoord;
      out vec4 fragColor;
      vec3 hsv2rgb(vec3 c) {
        vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
        vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
        return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
      }
      void main() {
        // Sample the raw depth texture (16-bit values packed in RG channels)
        vec4 rawDepthSample = texture(u_depthTexture, v_texCoord);
        // Reconstruct 16-bit depth value from RG channels
        float highByte = rawDepthSample.r * 255.0;
        float lowByte = rawDepthSample.g * 255.0;
        float rawDepth = highByte * 256.0 + lowByte;
        // Convert to meters (PRESERVED)
        float depthInMeters = rawDepth * u_rawValueToMeters;
        if (depthInMeters < u_depthMin || depthInMeters > u_depthMax) {
          fragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }
        float normalizedDepth = (depthInMeters - u_depthMin) / (u_depthMax - u_depthMin);
        if (u_useColorMapping) {
          float hue = (1.0 - normalizedDepth) * 280.0 / 360.0;
          vec3 hsv = vec3(hue, 1.0, 1.0);
          vec3 rgb = hsv2rgb(hsv);
          fragColor = vec4(rgb, 1.0);
        } else {
          float brightness = 1.0 - normalizedDepth;
          fragColor = vec4(brightness, brightness, brightness, 1.0);
        }
      }
    `,
    )

    if (!vertexShader || !fragmentShader) return

    const program = createProgram(gl, vertexShader, fragmentShader)
    if (!program) return

    shaderProgramRef.current = program

    uniformLocationsRef.current = {
      depthTexture: gl.getUniformLocation(program, 'u_depthTexture'),
      depthMin: gl.getUniformLocation(program, 'u_depthMin'),
      depthMax: gl.getUniformLocation(program, 'u_depthMax'),
      useColorMapping: gl.getUniformLocation(program, 'u_useColorMapping'),
      rawValueToMeters: gl.getUniformLocation(program, 'u_rawValueToMeters'),
    }

    // full-screen quad
    const vertices = new Float32Array([-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, 1, 1, 1, 0])

    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
    vertexBufferRef.current = buffer

    const vao = gl.createVertexArray()
    vaoRef.current = vao
    gl.bindVertexArray(vao)

    const positionLocation = gl.getAttribLocation(program, 'a_position')
    const texCoordLocation = gl.getAttribLocation(program, 'a_texCoord')

    gl.enableVertexAttribArray(positionLocation)
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 16, 0)

    gl.enableVertexAttribArray(texCoordLocation)
    gl.vertexAttribPointer(texCoordLocation, 2, gl.FLOAT, false, 16, 8)

    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
  }

  const startXRSession = async () => {
    if (!navigator.xr) return

    // Ensure WebGL is initialized before starting XR
    if (!glRef.current) {
      initWebGL()
      if (!glRef.current) return
    }

    const overlayElement = document.getElementById('xr-overlay')
    if (!overlayElement) throw new Error('DOM overlay element not found')

    try {
      const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['depth-sensing'],
        optionalFeatures: ['local', 'local-floor', 'unbounded', 'dom-overlay'],
        depthSensing: {
          usagePreference: ['cpu-optimized', 'gpu-optimized'],
          dataFormatPreference: ['luminance-alpha', 'float32'],
        },
        domOverlay: { root: overlayElement },
      })

      xrSessionRef.current = session

      await session.updateRenderState({
        baseLayer: new XRWebGLLayer(session, glRef.current),
      })

      const referenceSpace = await session.requestReferenceSpace('unbounded')
      xrRefSpaceRef.current = referenceSpace

      setIsSessionActive(true)
      session.requestAnimationFrame(onXRFrame)

      session.addEventListener('end', () => {
        setIsSessionActive(false)
        xrSessionRef.current = null
        xrRefSpaceRef.current = null
      })
    } catch (err) {
      setError('Failed to start XR session: ' + (err as Error).message)
    }
  }

  const onXRFrame = (_: number, frame: XRFrame) => {
    const session = frame.session
    session.requestAnimationFrame(onXRFrame)

    frameCountRef.current++

    const baseLayer = session.renderState.baseLayer
    if (!xrRefSpaceRef.current) {
      return
    }

    const pose = frame.getViewerPose(xrRefSpaceRef.current)
    if (!pose) return

    const gl = glRef.current
    const program = shaderProgramRef.current
    if (!gl || !program) {
      return
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, baseLayer?.framebuffer || null)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)

    for (const view of pose.views) {
      const viewport = baseLayer?.getViewport(view)
      if (!viewport) continue
      gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height)

      const depthData = frame.getDepthInformation?.(view)
      if (depthData) {
        renderDepthInformationGPU(depthData)
      }
    }
  }

  const renderDepthInformationGPU = (depthData: XRDepthInformation) => {
    if (!glRef.current || !shaderProgramRef.current) return

    const gl = glRef.current

    gl.useProgram(shaderProgramRef.current)

    // Create/update depth texture (uploads raw packed data)
    const depthTexture = createRawDepthTexture(gl, depthData)
    if (!depthTexture) return

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, depthTexture)

    // depthData-dependent uniform updated each frame (PRESERVED logic)
    const u = uniformLocationsRef.current
    if (u.rawValueToMeters) gl.uniform1f(u.rawValueToMeters, depthData.rawValueToMeters)

    // Draw full-screen quad
    renderFullScreenQuad(gl)

    gl.deleteTexture(depthTexture)
  }

  const createRawDepthTexture = (gl: WebGL2RenderingContext, depthData: XRDepthInformation) => {
    if (!('data' in depthData)) {
      console.error('No data property in depth information')
      return null
    }

    const texture = gl.createTexture()
    if (!texture) return null

    gl.bindTexture(gl.TEXTURE_2D, texture)

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    try {
      // PRESERVED packing: 16-bit into RG of an RGBA8 texture
      const dataArr = new Int16Array(depthData.data as ArrayBuffer)
      const rgbaData = new Uint8Array(depthData.width * depthData.height * 4)
      for (let i = 0; i < dataArr.length; i++) {
        const rawDepth = dataArr[i]
        const idx = i * 4
        rgbaData[idx] = (rawDepth >> 8) & 0xff
        rgbaData[idx + 1] = rawDepth & 0xff
        rgbaData[idx + 2] = 0
        rgbaData[idx + 3] = 255
      }
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        depthData.width,
        depthData.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        rgbaData,
      )
    } catch (e) {
      console.error('Failed to create raw depth texture:', e)
      gl.deleteTexture(texture)
      return null
    }

    return texture
  }

  const createShader = (gl: WebGL2RenderingContext, type: number, source: string) => {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('Shader compilation error:', gl.getShaderInfoLog(shader))
      gl.deleteShader(shader)
      return null
    }
    return shader
  }

  const createProgram = (
    gl: WebGL2RenderingContext,
    vertexShader: WebGLShader,
    fragmentShader: WebGLShader,
  ) => {
    const program = gl.createProgram()
    if (!program) return null
    gl.attachShader(program, vertexShader)
    gl.attachShader(program, fragmentShader)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('Program linking error:', gl.getProgramInfoLog(program))
      gl.deleteProgram(program)
      return null
    }
    return program
  }

  const renderFullScreenQuad = (gl: WebGL2RenderingContext) => {
    if (vaoRef.current) {
      gl.bindVertexArray(vaoRef.current)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      gl.bindVertexArray(null)
      return
    }
    if (!shaderProgramRef.current || !vertexBufferRef.current) return
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBufferRef.current)
    const positionLocation = gl.getAttribLocation(shaderProgramRef.current, 'a_position')
    const texCoordLocation = gl.getAttribLocation(shaderProgramRef.current, 'a_texCoord')
    gl.enableVertexAttribArray(positionLocation)
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 16, 0)
    gl.enableVertexAttribArray(texCoordLocation)
    gl.vertexAttribPointer(texCoordLocation, 2, gl.FLOAT, false, 16, 8)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  return {
    canvasRef,
    isXRSupported,
    isSessionActive,
    error,
    startXRSession,
    depthMin,
    depthMax,
    useColorMapping,
    setDepthRange,
    setUseColorMapping,
  }
}

export function DepthVisualization({
  depthState,
}: {
  depthState: ReturnType<typeof useDepthVisualization>
}) {
  const {
    canvasRef,
    isSessionActive,
    depthMin,
    depthMax,
    useColorMapping,
    setDepthRange,
    setUseColorMapping,
  } = depthState

  return (
    <>
      <canvas
        ref={canvasRef}
        className={isSessionActive ? 'h-full w-full' : 'hidden'}
        style={isSessionActive ? { position: 'fixed', top: 0, left: 0, zIndex: -1 } : {}}
      />

      {/* DOM Overlay for AR Controls */}
      <div id="xr-overlay" className="absolute top-4 left-4 z-50 min-w-[250px]">
        {isSessionActive && (
          <div className="space-y-3 rounded-lg bg-black/90 p-4 text-white">
            <h3 className="text-lg font-bold text-white">AR Controls</h3>

            <div className="space-y-2">
              <Label className="text-sm font-medium text-white">
                Depth Range: {depthMin} - {depthMax}m
              </Label>
              <Slider
                defaultValue={[0.5, 10]}
                value={[depthMin, depthMax]}
                onValueChange={(value) => {
                  const newMin = Math.min(...value)
                  const newMax = Math.max(...value)
                  setDepthRange([newMin, newMax])
                }}
                min={0}
                max={50}
                step={0.5}
                className="w-full"
              />
            </div>

            <div className="flex items-center space-x-2">
              <Checkbox
                id="ar-color-mapping"
                checked={useColorMapping}
                onCheckedChange={(checked: boolean) => {
                  setUseColorMapping(checked)
                }}
              />
              <Label htmlFor="ar-color-mapping" className="text-sm font-medium text-white">
                Rainbow Colors
              </Label>
            </div>
          </div>
        )}
      </div>
    </>
  )
}
