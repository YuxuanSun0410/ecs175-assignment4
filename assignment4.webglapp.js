'use strict'

import Quad from './assignment4.quad.js'
import FrameBufferObject from './assignment4.fbo.js'

import * as mat4 from './js/lib/glmatrix/mat4.js'
import * as vec3 from './js/lib/glmatrix/vec3.js'
import { OrthoCamera, PerspectiveCamera } from './js/utils/camera.js'
import WebGlApp from './js/app/webglapp.js'

/**
 * @Class
 * WebGlApp that will call basic GL functions, manage a list of shapes, and take care of rendering them
 * 
 * This class will use the Shapes that you have implemented to store and render them
 */
class RenderPasses extends WebGlApp 
{
    /**
     * Initializes the app with a box, and the model, view, and projection matrices
     * 
     * @param {WebGL2RenderingContext} gl The webgl2 rendering context
     * @param {Map<String,Shader>} shader The shaders to be used to draw the object
     * @param {AppState} app_state The state of the UI
     */
    constructor( gl, shaders )
    {
        super( gl, shaders )

        // Create a screen quad instance
        this.quad = new Quad( gl, this.quad_shader )

        // Create a framebuffer object
        this.fbo_pixel_filter = new FrameBufferObject(gl)
        this.fbo_directional = new FrameBufferObject(gl)
        this.fbo_point = new FrameBufferObject(gl)

        this.fbo_directional.resize( gl, 1024, 1024 )
        this.fbo_point.resize( gl, 1024, 1024 )

        this.fbo_preview = false
        this.fbo = this.fbo_pixel_filter
        this.preview = document.getElementById('preview')
    }

    renderpass_normal( gl, canvas_width, canvas_height, excludes = null )
    {
        this.scene.setShader(gl, this.shaders[this.active_shader])

        // Set viewport and clear canvas
        this.setViewport( gl, canvas_width, canvas_height )
        this.clearCanvas( gl )
        this.scene.render( gl, excludes )
    }

    renderpass_pixel_filter( gl, canvas_width, canvas_height )
    {
        // First rendering pass
        this.fbo_pixel_filter.resize( gl, canvas_width, canvas_height )
        this.fbo_pixel_filter.bindFramebuffer( gl )

        this.renderpass_normal( gl, canvas_width, canvas_height, [] )

        this.fbo_pixel_filter.unbindFramebuffer( gl )
        this.fbo = this.fbo_pixel_filter

        // Second rendering pass
        this.setViewport( gl, canvas_width, canvas_height )
        this.clearCanvas( gl )

        const filter_mode = parseInt(document.getElementById('selectFilterSelect').value)

        this.quad.render(
            gl,
            filter_mode,
            this.fbo_pixel_filter.getColorTexture(),
            this.fbo_pixel_filter.getDepthTexture()
        )
        
        this.scene.render( gl, [ 'light' ] )
        if (this.fbo_preview && this.preview) {
            this.fbo_pixel_filter.toHTMLImage(gl, this.preview)
        }
    }

    do_depth_pass(gl, fbo, current_light)
    {
        // compute the scale of the current scene
        let scale = mat4.getScaling(vec3.create(), this.scene.scenegraph.transformation)

        // compute camera matrices from the light
        let shadow_camera = current_light.getCamera(scale)
        let shadow_v = shadow_camera.getViewMatrix()
        let shadow_p = shadow_camera.getProjectionMatrix()

        // first rendering pass
        fbo.bindFramebuffer(gl)

        this.setViewport(gl, fbo.width, fbo.height)
        this.clearCanvas(gl)

        gl.enable(gl.CULL_FACE)
        gl.cullFace(gl.FRONT)

        // 用普通 scene/phong shader，不要用 final shadow shader
        this.scene.setShader(gl, this.shaders['2'])   // 这里改成你项目里 phong 的实际 key
        let shader = this.shaders['2']

        shader.use()
        shader.setUniform4x4f('u_v', shadow_v)
        shader.setUniform4x4f('u_p', shadow_p)

        // 如果这个 shader 需要 eye，就顺手传一下
        if (shader.setUniform3f) {
            let eye = shadow_camera.getEye()
            shader.setUniform3f('u_eye', eye)
        }

        shader.unuse()

        this.scene.render(gl, ['light'])   // floor 不要排除

        gl.cullFace(gl.BACK)
        fbo.unbindFramebuffer(gl)

        // restore active shader
        this.scene.setShader(gl, this.shaders[this.active_shader])

        return mat4.multiply(mat4.create(), shadow_p, shadow_v)
    }

    renderpass_shadowmap( gl, canvas_width, canvas_height )
    {
        // compute the light-camera matrices for both lights
        let u_shadow_pv_directional = mat4.identity(mat4.create())
        let u_shadow_pv_point = mat4.identity(mat4.create())

        if (this.first_directional_light) {
            u_shadow_pv_directional =
                this.do_depth_pass(gl, this.fbo_directional, this.first_directional_light)
            this.fbo = this.fbo_directional
        }

        if (this.first_point_light) {
            u_shadow_pv_point =
                this.do_depth_pass(gl, this.fbo_point, this.first_point_light)
            if (!this.first_directional_light) {
                this.fbo = this.fbo_point
            }
        }

        // final rendering pass
        this.setViewport(gl, canvas_width, canvas_height)
        this.clearCanvas(gl)

        this.scene.setShader(gl, this.shadow_shader)

        {
            let shader = this.shadow_shader
            shader.use()

            // restore camera matrices
            shader.setUniform4x4f('u_v', this.camera.getViewMatrix())
            shader.setUniform4x4f('u_p', this.camera.getProjectionMatrix())

            // restore camera position
            const eye = this.camera.getEye()
            shader.setUniform3f('u_eye', eye)

            // pass light-camera matrices
            shader.setUniform4x4f('u_shadow_pv_directional', u_shadow_pv_directional)
            shader.setUniform4x4f('u_shadow_pv_point', u_shadow_pv_point)

            // activate the depth texture for the directional light
            gl.activeTexture(gl.TEXTURE0)
            gl.bindTexture(gl.TEXTURE_2D, this.fbo_directional.getDepthTexture())
            shader.setUniform1i('u_shadow_tex_directional', 0)

            // activate the depth texture for the point light
            gl.activeTexture(gl.TEXTURE1)
            gl.bindTexture(gl.TEXTURE_2D, this.fbo_point.getDepthTexture())
            shader.setUniform1i('u_shadow_tex_point', 1)

            shader.unuse()
        }

        // render the scene normally without light gizmos
        this.scene.render( gl, [ 'light' ] )

        // finally render the light annotations
        if (this.first_directional_light) this.first_directional_light.render( gl )
        if (this.first_point_light) this.first_point_light.render( gl )
        if (this.fbo_preview && this.preview) {
            this.fbo.toHTMLImage(gl, this.preview)
    
        }
    }
}
export default RenderPasses
