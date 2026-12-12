import AuthLayout from "../components/AuthLayout";
import "./Login.css";
import { Link } from "react-router-dom";
function Login() {
    return (
        <AuthLayout>
            <div className="login">
            <h2>Login Form</h2>
                <form>
                    <label>User Name:</label><br></br>
                    <input type="text" placeholder="Enter Your Name"></input>
                    <br></br>
                    <label>Password:</label><br></br>
                    <input type="password" placeholder="Enter Your Name"></input>
                    <br></br>
                    <button>Login</button>
                    <p>Don't hava a account ?<a href="/register">Register Here</a></p>
                </form>
            </div>
        </AuthLayout>
    )
}
export default Login;