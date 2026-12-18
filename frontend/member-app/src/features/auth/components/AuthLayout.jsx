function AuthLayout({ children }) {
    return (
        <div className="auth-layout">
            <div className="auth-branding">
                <h2>Welcome To Circle UP</h2>
                <h2>Connect Wiht Your Friends</h2>
            </div>
            <div className="auth-content">
               {children}
            </div>
        </div>
    )
}
export default AuthLayout;