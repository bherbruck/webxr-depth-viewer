import { DepthVisualization, useDepthVisualization } from './components/depth-viewer'
import { Button } from '@/components/ui/button'

function App() {
  const depthState = useDepthVisualization()
  const { isXRSupported, isSessionActive, error, startXRSession } = depthState

  console.log('Running...')
  return (
    <div className="bg-background min-h-svh">
      <DepthVisualization depthState={depthState} />
      
      {!isSessionActive && (
        <div className="min-h-svh flex flex-col">
          <div className="pt-8 pb-4">
            <h2 className="text-4xl font-bold text-center">WebXR Depth Viewer</h2>
          </div>
          
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center space-y-4">
              {error && (
                <div className="text-red-500 mb-4">{error}</div>
              )}
              
              <Button
                onClick={startXRSession}
                disabled={!isXRSupported}
              size="lg"
              className="text-2xl px-12 py-6 h-auto"
            >
              {isXRSupported ? 'Start AR Session' : 'AR Not Supported'}
            </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
